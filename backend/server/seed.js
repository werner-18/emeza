import "dotenv/config";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { pool } from "./db.js";

const developerEmail = "admin@dineanddash.local";
const developerPassword = process.env.DEMO_ADMIN_PASSWORD || "DineDash!2026";
const restaurantAdminEmail = "owner@thegoodtable.local";
const restaurantAdminPassword = process.env.DEMO_RESTAURANT_ADMIN_PASSWORD || "Restaurant!2026";

try {
  const [existingDeveloper] = await pool.execute(
    "SELECT id FROM platform_users WHERE email = ?",
    [developerEmail],
  );
  if (!existingDeveloper.length) {
    await pool.execute(
      "INSERT INTO platform_users (id, name, email, password_hash) VALUES (?, 'Demo Developer Admin', ?, ?)",
      [randomUUID(), developerEmail, await bcrypt.hash(developerPassword, 12)],
    );
  }

  const [existing] = await pool.execute("SELECT id FROM restaurants WHERE slug = 'the-good-table-demo'");
  let restaurantId = existing[0]?.id;
  if (!restaurantId) {
    restaurantId = randomUUID();
    await pool.execute(
      `INSERT INTO restaurants (id, name, slug, email, phone, address, currency, settings)
       VALUES (?, 'The Good Table', 'the-good-table-demo', ?, '+250 788 000 000', 'Kigali, Rwanda', 'RWF', ?)`,
      [restaurantId, restaurantAdminEmail, JSON.stringify({ taxPercent: 0, serviceChargePercent: 0, tipOptions: [5, 10, 15], allowReviewUpdates: false })],
    );
  } else {
    await pool.execute(
      "UPDATE restaurants SET email = ? WHERE id = ? AND LOWER(email) = LOWER(?)",
      [restaurantAdminEmail, restaurantId, developerEmail],
    );
  }

  const [existingUser] = await pool.execute(
    "SELECT id FROM users WHERE restaurant_id = ? AND email = ?",
    [restaurantId, restaurantAdminEmail],
  );
  if (!existingUser.length) {
    await pool.execute(
      "INSERT INTO users (id, restaurant_id, name, email, password_hash, role) VALUES (?, ?, 'Demo Restaurant Admin', ?, ?, 'restaurant_admin')",
      [randomUUID(), restaurantId, restaurantAdminEmail, await bcrypt.hash(restaurantAdminPassword, 12)],
    );
  }

  const [tableCount] = await pool.execute("SELECT COUNT(*) AS count FROM restaurant_tables WHERE restaurant_id = ?", [restaurantId]);
  if (!Number(tableCount[0].count)) {
    for (let table = 1; table <= 8; table += 1) {
      await pool.execute(
        "INSERT INTO restaurant_tables (id, restaurant_id, table_number, qr_id) VALUES (?, ?, ?, ?)",
        [randomUUID(), restaurantId, String(table), randomUUID()],
      );
    }
  }

  console.log("Sample platform and restaurant accounts are ready with an empty menu.");
  console.log(`Developer Admin login: ${developerEmail}`);
  console.log(`Developer Admin password: ${developerPassword}`);
  console.log(`Restaurant Admin login: ${restaurantAdminEmail}`);
  console.log(`Restaurant Admin password: ${restaurantAdminPassword}`);
  console.log("Demo restaurant: The Good Table (8 QR-enabled tables)");
} catch (error) {
  console.error("Could not seed the database:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
