import mysql from "mysql2/promise";

// Hosted MySQL (PlanetScale, Aiven, DigitalOcean, Azure, RDS and most shared
// hosts) requires TLS. Enable it with DATABASE_SSL=true.
const sslEnabled = String(process.env.DATABASE_SSL || "").toLowerCase() === "true";
const production = process.env.NODE_ENV === "production";
const dbHost = process.env.DATABASE_HOST || "";
const localHost = /^(localhost|127\.0\.0\.1|::1)$/i.test(dbHost);

// In production the database is hosted (for example TiDB Cloud). A missing host
// or a localhost value would silently try port 3306 on the server itself and
// fail with ECONNREFUSED, so stop at startup with a clear message instead.
if (production && (!dbHost || localHost)) {
  throw new Error("DATABASE_HOST must be set to the hosted database host in production (localhost is not allowed). Set DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD and DATABASE_NAME.");
}

export const pool = mysql.createPool({
  host: dbHost || "localhost",
  port: Number(process.env.DATABASE_PORT || 3306),
  user: process.env.DATABASE_USER || "root",
  password: process.env.DATABASE_PASSWORD || "",
  database: process.env.DATABASE_NAME || "dine_and_dash",
  waitForConnections: true,
  connectionLimit: Number(process.env.DATABASE_POOL_SIZE) || 10,
  queueLimit: 0,
  decimalNumbers: false,
  timezone: "Z",
  charset: "utf8mb4",
  enableKeepAlive: true,
  ...(sslEnabled ? { ssl: { rejectUnauthorized: String(process.env.DATABASE_SSL_VERIFY || "").toLowerCase() === "true" } } : {}),
});

export async function inTransaction(task) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await task(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
