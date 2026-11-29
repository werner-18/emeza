import "dotenv/config";
import { pool } from "./db.js";

try {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [itemCounts] = await connection.execute("SELECT COUNT(*) AS count FROM menu_items");
    const [categoryCounts] = await connection.execute("SELECT COUNT(*) AS count FROM menu_categories");
    await connection.execute("DELETE FROM menu_items");
    await connection.execute("DELETE FROM menu_categories");
    await connection.commit();
    console.log(`Cleared ${itemCounts[0].count} menu items and ${categoryCounts[0].count} categories across all restaurants.`);
    console.log("Restaurant, staff, table, QR, order, and other records were left unchanged.");
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
} catch (error) {
  console.error("Could not clear restaurant menus:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
