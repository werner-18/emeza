import mysql from "mysql2/promise";

// Hosted MySQL (PlanetScale, Aiven, DigitalOcean, Azure, RDS and most shared
// hosts) requires TLS. Enable it with DATABASE_SSL=true.
const sslEnabled = String(process.env.DATABASE_SSL || "").toLowerCase() === "true";

export const pool = mysql.createPool({
  host: process.env.DATABASE_HOST || "localhost",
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
