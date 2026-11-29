/**
 * Hard safety guard shared by the destructive test suites.
 *
 * tests/audit.mjs creates and deletes restaurants, tables, orders and staff
 * accounts, and tests/retention.mjs boots a second API instance whose startup
 * cleanup walks every enabled retention policy in the database. Pointed at a
 * live database that is data loss, so both suites refuse to start unless the
 * database they are actually connected to is unmistakably a throwaway one.
 *
 * Allowed when either:
 *   - the connected database name looks like a scratch database, e.g.
 *     dine_and_dash_test, emeza_audit, ci_emeza; or
 *   - AUDIT_ALLOW says so explicitly: "1"/"true"/"yes"/"on"/"*", or the exact
 *     database name (which guards against pointing .env somewhere else).
 *
 * A production configuration (NODE_ENV=production) is only accepted with the
 * exact database name in AUDIT_ALLOW, never with a bare "1".
 */

const TRUTHY = new Set(["1", "true", "yes", "y", "on", "*"]);

/** Database names that are clearly disposable. */
export const THROWAWAY_DATABASE_NAME = /(^|[_\-.])(test|tests|testing|audit|ci|scratch|sandbox|tmp|throwaway)([_\-.]|$)/i;

export class UnsafeDatabaseError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsafeDatabaseError";
  }
}

export function isThrowawayDatabaseName(name) {
  return typeof name === "string" && name.length > 0 && THROWAWAY_DATABASE_NAME.test(name);
}

export function auditAllowValue() {
  return String(process.env.AUDIT_ALLOW ?? "").trim();
}

/**
 * True when AUDIT_ALLOW opts in. A bare truthy value opts in for any database;
 * the exact database name is accepted too and is the only form accepted in
 * production configurations.
 */
export function allowsAnyDatabase(value = auditAllowValue()) {
  return TRUTHY.has(value.toLowerCase());
}

export function allowsNamedDatabase(name, value = auditAllowValue()) {
  return Boolean(value) && Boolean(name) && value.toLowerCase() === String(name).toLowerCase();
}

/**
 * Verifies the live connection (not just the env file) is safe to test against.
 * Throws UnsafeDatabaseError with instructions instead of running anything
 * destructive. Returns the connection identity for logging.
 */
export async function assertThrowawayDatabase(pool, suite = "this test suite") {
  let identity;
  try {
    const [rows] = await pool.query(
      "SELECT DATABASE() AS name, @@hostname AS host, @@port AS port, @@version AS version",
    );
    identity = rows[0];
  } catch (error) {
    throw new UnsafeDatabaseError(
      `${suite} cannot confirm which database it is connected to (${error.message}). ` +
        "It refuses to run without that check. Verify DATABASE_* and that MySQL is reachable.",
    );
  }

  const name = identity?.name || "";
  const host = identity?.host || "unknown";
  const port = identity?.port || "unknown";
  const target = `${name || "(no database selected)"} on ${host}:${port}`;
  const allow = auditAllowValue();
  const flagAllowsAny = allowsAnyDatabase(allow);
  const flagNamesIt = allowsNamedDatabase(name, allow);
  const production = String(process.env.NODE_ENV || "").toLowerCase() === "production";
  const nameIsSafe = isThrowawayDatabaseName(name);

  // Production configuration: only a flag naming this exact database is enough.
  // Anything else: a scratch-looking name, or an explicit opting-in flag.
  const safe = production ? flagNamesIt : nameIsSafe || flagAllowsAny || flagNamesIt;

  if (!safe) {
    const reason = production
      ? "NODE_ENV=production requires AUDIT_ALLOW to name this exact database."
      : "the database name does not look like a scratch database and AUDIT_ALLOW is not set.";
    throw new UnsafeDatabaseError(
      `${suite} refuses to run against "${target}": ${reason}\n` +
        "  These suites create and then delete real restaurants, and the retention suite\n" +
        "  runs cleanup for every enabled retention policy in this database.\n" +
        "  Fix by " + (production
          ? "setting AUDIT_ALLOW to this exact database name if you really intend to test here."
          : "either:\n" +
            `    - pointing DATABASE_NAME at a throwaway database (e.g. ${name || "dine_and_dash"}_test), or\n` +
            "    - confirming it explicitly: AUDIT_ALLOW=1 (or AUDIT_ALLOW=<exact database name>)."),
    );
  }

  const how = flagNamesIt ? "AUDIT_ALLOW names this database"
    : flagAllowsAny ? "AUDIT_ALLOW is set"
      : "throwaway database name";
  console.log(`${suite} target: ${target} (mysql ${identity?.version || "unknown"}) — allowed because ${how}.`);
  return { name, host, port, version: identity?.version, allowedBy: flagNamesIt || flagAllowsAny ? "flag" : "name" };
}
