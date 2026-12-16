// Tests a hosted MySQL connection (TiDB Cloud Starter, freeDB, or any
// DATABASE_* host) and can import the local SQL dump into an empty database.
//
// Usage, from backend/:
//   node scripts/freedb-import.mjs
//   node scripts/freedb-import.mjs --env .env.remote --import ../e-meza-backup.sql
//
// Credentials come from a local, gitignored env file: .env.remote if it
// exists, otherwise .env.freedb. Never prints the password: only its length
// and any whitespace/quote problems.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import dotenv from "dotenv";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const defaultEnv = fs.existsSync(path.resolve(backendRoot, ".env.remote")) ? ".env.remote" : ".env.freedb";
const envFile = path.resolve(backendRoot, flag("--env", defaultEnv));
const sqlFile = path.resolve(backendRoot, flag("--import", "../e-meza-backup.sql"));
const force = args.includes("--force");

function fail(message, hint) {
  console.error(`\n[FAIL] ${message}`);
  if (hint) console.error(`       ${hint}`);
  process.exit(1);
}

if (!fs.existsSync(envFile)) {
  fail(`env file not found: ${envFile}`, "Create it next to backend/package.json with DATABASE_* lines.");
}

const raw = dotenv.parse(fs.readFileSync(envFile));
const pick = (key, fallback) => (raw[key] === undefined || raw[key] === "" ? fallback : raw[key]);


const config = {
    host: pick("DATABASE_HOST", "localhost"),
    port: Number(pick("DATABASE_PORT", 3306)),
    user: pick("DATABASE_USER", ""),
    password: pick("DATABASE_PASSWORD", ""),
    database: pick("DATABASE_NAME", ""),
    connectTimeout: 15000,

    // Allow multiple SQL statements during database import
    multipleStatements: true,
};


console.log(`env file   : ${path.relative(backendRoot, envFile)}`);
console.log(`target     : ${config.user}@${config.host}:${config.port}/${config.database || "(none)"}`);
console.log(`password   : ${config.password.length} characters`);

// Catch the mistakes that produce a misleading "Access denied".
const pw = config.password;
const problems = [];
if (pw.length === 0) problems.push("DATABASE_PASSWORD is empty");
if (/[\r\n]/.test(pw)) problems.push("password contains a line break (copied over several lines?)");
else if (pw !== pw.trim()) problems.push("password has leading/trailing whitespace");
if (/^(['"]).*\1$/.test(pw)) problems.push("password is wrapped in quotes");
if (problems.length) {
  fail(`the env file looks wrong: ${problems.join("; ")}`, "Fix the DATABASE_PASSWORD line and run again.");
}

// Hosted MySQL (TiDB Cloud, freeDB) requires TLS. The provider certificate is
// checked only when DATABASE_SSL_VERIFY=true is in the env file.
const ssl = { rejectUnauthorized: String(raw.DATABASE_SSL_VERIFY || "").toLowerCase() === "true" };

async function attempt(label, options) {
  try {
    const connection = await mysql.createConnection(options);
    const [[info]] = await connection.query("SELECT VERSION() AS version, CURRENT_USER() AS who");
    const [sslRows] = await connection.query("SHOW STATUS LIKE 'Ssl_cipher'");
    console.log(`\n[OK] ${label}`);
    console.log(`  server : ${info.version}`);
    console.log(`  auth as: ${info.who}`);
    console.log(`  TLS    : ${sslRows[0]?.Value ? sslRows[0].Value : "no cipher reported"}`);
    return connection;
  } catch (error) {
    console.error(`\n[FAIL] ${label} -> ${error.code || "ERROR"} ${error.message}`);
    return null;
  }
}

// 1) Auth-only check, no database selected.

const serverConnection = await attempt(
  "connect + authenticate (no database selected)",
  {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    ssl,
    connectTimeout: config.connectTimeout,

    // Enable multiple SQL statements on this connection
    multipleStatements: true,
  }
);


if (!serverConnection) {
  fail(
    "the server refused the login.",
    "If it says ER_ACCESS_DENIED_ERROR, the password is wrong or the user is not the one for this database. Re-copy it from the freeDB dashboard."
  );
}

// 2) Database-level check.
let connection = serverConnection;
if (config.database) {
  try {
    await connection.query("USE ??", [config.database]);
    console.log(`\n[OK] database ${config.database} is reachable`);
  } catch (error) {
    fail(`cannot use database ${config.database}: ${error.code} ${error.message}`, "Check DATABASE_NAME against the dashboard.");
  }
}

async function tableReport(conn) {
  const [rows] = await conn.query(
    `SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
    [config.database]
  );
  if (rows.length === 0) {
    console.log("  tables : none yet");
    return 0;
  }
  console.log(`  tables : ${rows.length}`);
  for (const row of rows) {
    const [[count]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${row.name}\``);
    console.log(`    - ${row.name}: ${count.n} rows`);
  }
  return rows.length;
}

const existing = await tableReport(connection);

// 3) Optional import into an empty database.
if (existing === 0 || force) {
  if (!fs.existsSync(sqlFile)) {
    fail(`backup not found: ${sqlFile}`, "Pass --import <path-to.sql>.");
  }
  if (existing > 0) console.log(`\n[--force] importing over ${existing} existing tables`);
  const sql = fs.readFileSync(sqlFile, "utf8");
  console.log(`\nImporting ${path.basename(sqlFile)} (${(sql.length / 1024).toFixed(0)} KB, ${(sql.match(/^CREATE TABLE /gm) || []).length} CREATE TABLE statements)...`);
  try {
    await connection.query(sql);
  } catch (error) {
    fail(`import stopped: ${error.code} ${error.message}`, "The database may be partially loaded; fix the error and re-run with --force.");
  }
  console.log("\n[OK] import finished");
  console.log("After import:");
  await tableReport(connection);
} else {
  console.log("\nSkipped the import: the database already has tables. Use --force to overwrite.");
}

await connection.end();
console.log("\nDone. Use these variables on Render (Sites/Render dashboard -> Environment):");
console.log("  DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD, DATABASE_NAME, DATABASE_SSL=true, DATABASE_SSL_VERIFY=false, DATABASE_POOL_SIZE=5");
