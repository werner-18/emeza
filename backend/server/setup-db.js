import "dotenv/config";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const database = process.env.DATABASE_NAME || "dine_and_dash";
if (!/^[A-Za-z0-9_]+$/.test(database)) {
  throw new Error("DATABASE_NAME may contain only letters, numbers, and underscores.");
}

const schemaPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "schema.sql");
const schema = await fs.readFile(schemaPath, "utf8");
const statements = schema.split(";").map((statement) => statement.trim()).filter(Boolean);
if (statements.length < 3 || !statements[0].startsWith("CREATE DATABASE IF NOT EXISTS") || !statements[1].startsWith("USE ")) {
  throw new Error("server/schema.sql does not have the expected database and table statements.");
}

// Managed MySQL (Aiven, RDS, DigitalOcean, Railway's public proxy) requires TLS.
const sslEnabled = String(process.env.DATABASE_SSL || "").toLowerCase() === "true";

let connection;
try {
  connection = await mysql.createConnection({
    host: process.env.DATABASE_HOST || "127.0.0.1",
    port: Number(process.env.DATABASE_PORT || 3306),
    user: process.env.DATABASE_USER || "root",
    password: process.env.DATABASE_PASSWORD || "",
    ...(sslEnabled ? { ssl: { rejectUnauthorized: String(process.env.DATABASE_SSL_VERIFY || "").toLowerCase() === "true" } } : {}),
  });
  // Managed providers create the database for you and the account frequently
  // cannot issue CREATE DATABASE. That is not an error: carry on with the
  // database named by DATABASE_NAME.
  try {
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } catch (error) {
    if (!["ER_DBACCESS_DENIED_ERROR", "ER_ACCESS_DENIED_ERROR", "ER_SPECIFIC_ACCESS_DENIED_ERROR"].includes(error.code)) throw error;
    console.warn(`Skipped CREATE DATABASE (${error.code}); using the existing "${database}" database.`);
  }
  await connection.query(`USE \`${database}\``);
  for (const statement of statements.slice(2)) {
    await connection.query(statement);
  }
  const [restaurantActiveColumn] = await connection.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'restaurants' AND COLUMN_NAME = 'active'`,
    [database],
  );
  if (!restaurantActiveColumn.length) {
    await connection.query("ALTER TABLE restaurants ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE AFTER settings");
  }
  await connection.query(
    "ALTER TABLE users MODIFY role ENUM('admin','restaurant_admin','staff') NOT NULL DEFAULT 'staff'",
  );
  const [developerAccounts] = await connection.execute(
    "SELECT id, name, email, password_hash, active FROM users WHERE LOWER(email) = 'admin@dineanddash.local'",
  );
  for (const account of developerAccounts) {
    const [existingPlatformAccounts] = await connection.execute(
      "SELECT id FROM platform_users WHERE LOWER(email) = LOWER(?)",
      [account.email],
    );
    if (!existingPlatformAccounts.length) {
      await connection.execute(
        "INSERT INTO platform_users (id, name, email, password_hash, active) VALUES (?, ?, ?, ?, ?)",
        [account.id, account.name, account.email, account.password_hash, account.active],
      );
    }
    await connection.execute("DELETE FROM users WHERE id = ?", [account.id]);
  }
  await connection.execute("UPDATE users SET role = 'restaurant_admin' WHERE role = 'admin'");
  const existingRestaurantAccounts = [
    { email: "boho@gmail.local", name: "BOHO", slug: "boho" },
    { email: "china@gmail.local", name: "CHINA", slug: "china" },
    { email: "thenest@gmail.local", name: "THE NEST", slug: "the-nest" },
    { email: "pillar@gmail.local", name: "THE PILLAR", slug: "the-pillar" },
    { email: "thenset@gmail.local", name: "THE NEST", slug: "the-nest" },
  ];
  for (const account of existingRestaurantAccounts) {
    const [users] = await connection.execute(
      "SELECT id, restaurant_id, active FROM users WHERE LOWER(email) = LOWER(?)",
      [account.email],
    );
    if (!users.length) continue;
    const [restaurants] = await connection.execute(
      "SELECT id FROM restaurants WHERE LOWER(email) = LOWER(?) OR LOWER(name) = LOWER(?) ORDER BY (LOWER(email) = LOWER(?)) DESC LIMIT 1",
      [account.email, account.name, account.email],
    );
    let restaurantId = restaurants[0]?.id;
    if (!restaurantId) {
      restaurantId = randomUUID();
      const slug = `${account.slug}-${restaurantId.slice(0, 8)}`;
      await connection.execute(
        `INSERT INTO restaurants (id, name, slug, email, currency, settings, active)
         VALUES (?, ?, ?, ?, 'RWF', ?, ?)`,
        [restaurantId, account.name, slug, account.email,
          JSON.stringify({ taxPercent: 0, serviceChargePercent: 0, tipOptions: [5, 10, 15], allowReviewUpdates: false }),
          users[0].active],
      );
    }
    await connection.execute(
      "UPDATE users SET restaurant_id = ?, role = 'restaurant_admin' WHERE id = ?",
      [restaurantId, users[0].id],
    );
    await connection.execute(
      "UPDATE restaurants SET email = ? WHERE id = ? AND LOWER(email) = 'admin@dineanddash.local'",
      [account.email, restaurantId],
    );
  }
  await connection.query(
    "ALTER TABLE users MODIFY role ENUM('restaurant_admin','staff') NOT NULL DEFAULT 'staff'",
  );
  const [deletedAtColumn] = await connection.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'deleted_at'`,
    [database],
  );
  if (!deletedAtColumn.length) {
    await connection.query("ALTER TABLE orders ADD COLUMN deleted_at TIMESTAMP NULL AFTER total");
  }
  const [paymentStatusColumn] = await connection.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'payment_status'`,
    [database],
  );
  if (!paymentStatusColumn.length) {
    await connection.query("ALTER TABLE orders ADD COLUMN payment_status ENUM('unpaid','paid') NOT NULL DEFAULT 'unpaid' AFTER status");
  }
  await connection.query(
    `UPDATE orders o
     JOIN bill_requests b ON b.restaurant_id = o.restaurant_id AND b.dining_session_id = o.dining_session_id
     SET o.payment_status = 'paid'
     WHERE b.status = 'paid' AND o.status <> 'cancelled' AND o.deleted_at IS NULL`,
  );
  const [deletedAtIndex] = await connection.execute(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_restaurant_deleted_time'`,
    [database],
  );
  if (!deletedAtIndex.length) {
    await connection.query("ALTER TABLE orders ADD KEY idx_orders_restaurant_deleted_time (restaurant_id, deleted_at, created_at)");
  }
  for (const [table, index, statement] of [
    ["orders", "idx_orders_restaurant_created", "ALTER TABLE orders ADD KEY idx_orders_restaurant_created (restaurant_id, created_at)"],
    ["bill_requests", "idx_bills_restaurant_requested", "ALTER TABLE bill_requests ADD KEY idx_bills_restaurant_requested (restaurant_id, requested_at)"],
    ["service_requests", "idx_service_restaurant_created", "ALTER TABLE service_requests ADD KEY idx_service_restaurant_created (restaurant_id, created_at)"],
  ]) {
    const [indexes] = await connection.execute(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?`,
      [database, table, index],
    );
    if (!indexes.length) await connection.query(statement);
  }
  const [categoryIndexes] = await connection.execute(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'menu_categories' AND INDEX_NAME = 'uq_menu_categories_restaurant_id'`,
    [database],
  );
  if (!categoryIndexes.length) {
    await connection.query("ALTER TABLE menu_categories ADD UNIQUE KEY uq_menu_categories_restaurant_id (restaurant_id, id)");
  }

  const [mismatchedItems] = await connection.execute(
    `SELECT COUNT(*) AS count FROM menu_items mi JOIN menu_categories mc ON mc.id = mi.category_id
     WHERE mc.restaurant_id <> mi.restaurant_id`,
  );
  if (Number(mismatchedItems[0].count)) {
    throw new Error("Menu items reference categories from another restaurant. Resolve those rows before applying the tenant-safe menu constraint.");
  }

  const [categoryConstraints] = await connection.execute(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'menu_items'
       AND REFERENCED_TABLE_NAME = 'menu_categories' AND CONSTRAINT_NAME <> 'fk_items_restaurant_category'`,
    [database],
  );
  for (const { CONSTRAINT_NAME: constraintName } of categoryConstraints) {
    const escapedName = constraintName.replaceAll("`", "``");
    await connection.query(`ALTER TABLE menu_items DROP FOREIGN KEY \`${escapedName}\``);
  }
  const [tenantConstraint] = await connection.execute(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'menu_items'
       AND CONSTRAINT_NAME = 'fk_items_restaurant_category'
       AND REFERENCED_TABLE_NAME = 'menu_categories'`,
    [database],
  );
  if (!tenantConstraint.length) {
    await connection.query(
      `ALTER TABLE menu_items ADD CONSTRAINT fk_items_restaurant_category
       FOREIGN KEY (restaurant_id, category_id) REFERENCES menu_categories(restaurant_id, id) ON DELETE RESTRICT`,
    );
  }

  async function ensureUniqueKey(table, key, columns) {
    const [existing] = await connection.execute(
      `SELECT COLUMN_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?
       ORDER BY SEQ_IN_INDEX`,
      [database, table, key],
    );
    if (existing.length && existing.map((row) => row.COLUMN_NAME).join(",") !== columns.join(",")) {
      throw new Error(`Index ${key} on ${table} exists with unexpected columns.`);
    }
    if (!existing.length) {
      await connection.query(`ALTER TABLE \`${table}\` ADD UNIQUE KEY \`${key}\` (${columns.map((column) => `\`${column}\``).join(", ")})`);
    }
  }

  async function ensureTenantForeignKey(table, name, columns, referencedTable, referencedColumns, onDelete = "RESTRICT") {
    const [existing] = await connection.execute(
      `SELECT k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.DELETE_RULE
       FROM information_schema.KEY_COLUMN_USAGE k
       LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.CONSTRAINT_SCHEMA = ? AND k.TABLE_NAME = ? AND k.CONSTRAINT_NAME = ?
       ORDER BY k.ORDINAL_POSITION`,
      [database, table, name],
    );
    const actualColumns = existing.map((row) => row.COLUMN_NAME);
    const actualReferences = existing.map((row) => `${row.REFERENCED_TABLE_NAME}.${row.REFERENCED_COLUMN_NAME}`);
    const expectedReferences = referencedColumns.map((column) => `${referencedTable}.${column}`);
    if (existing.length && (
      actualColumns.join(",") !== columns.join(",")
      || actualReferences.join(",") !== expectedReferences.join(",")
    )) {
      throw new Error(`Constraint ${name} on ${table} exists with unexpected columns.`);
    }
    if (existing.length && existing[0].DELETE_RULE !== onDelete.toUpperCase()) {
      await connection.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${name}\``);
      existing.length = 0;
    }
    if (!existing.length) {
      await connection.query(
        `ALTER TABLE \`${table}\` ADD CONSTRAINT \`${name}\`
         FOREIGN KEY (${columns.map((column) => `\`${column}\``).join(", ")})
         REFERENCES \`${referencedTable}\` (${referencedColumns.map((column) => `\`${column}\``).join(", ")})
         ON DELETE ${onDelete.toUpperCase()}`,
      );
    }
  }

  await ensureUniqueKey("restaurant_tables", "uq_restaurant_tables_restaurant_id", ["restaurant_id", "id"]);
  await ensureUniqueKey("dining_sessions", "uq_dining_sessions_restaurant_id", ["restaurant_id", "id"]);
  await ensureUniqueKey("orders", "uq_orders_restaurant_id", ["restaurant_id", "id"]);
  await ensureUniqueKey("bill_requests", "uq_bills_restaurant_id", ["restaurant_id", "id"]);
  await ensureUniqueKey("menu_items", "uq_menu_items_restaurant_id", ["restaurant_id", "id"]);
  await ensureUniqueKey("customers", "uq_customers_restaurant_id", ["restaurant_id", "id"]);

  const [customerIdColumn] = await connection.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'dining_sessions' AND COLUMN_NAME = 'customer_id'`,
    [database],
  );
  if (!customerIdColumn.length) await connection.query("ALTER TABLE dining_sessions ADD COLUMN customer_id CHAR(36) NULL AFTER restaurant_id");
  const [sessionsWithoutCustomer] = await connection.query("SELECT id, restaurant_id FROM dining_sessions WHERE customer_id IS NULL");
  for (const session of sessionsWithoutCustomer) {
    const customerId = randomUUID();
    await connection.execute("INSERT INTO customers (id, restaurant_id) VALUES (?, ?)", [customerId, session.restaurant_id]);
    await connection.execute("UPDATE dining_sessions SET customer_id = ? WHERE id = ? AND restaurant_id = ?", [customerId, session.id, session.restaurant_id]);
  }
  await connection.query("ALTER TABLE dining_sessions MODIFY customer_id CHAR(36) NOT NULL");

  async function backfillTenantColumn(table, parentTable, parentColumn) {
    const [columns] = await connection.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = 'restaurant_id'`,
      [database, table],
    );
    if (!columns.length) await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN restaurant_id CHAR(36) NULL AFTER id`);
    await connection.query(
      `UPDATE \`${table}\` child JOIN \`${parentTable}\` parent ON parent.id = child.\`${parentColumn}\`
       SET child.restaurant_id = parent.restaurant_id WHERE child.restaurant_id IS NULL`,
    );
    const [[invalid]] = await connection.query(
      `SELECT COUNT(*) AS count FROM \`${table}\` child
       LEFT JOIN \`${parentTable}\` parent ON parent.id = child.\`${parentColumn}\`
       WHERE child.restaurant_id IS NULL OR parent.id IS NULL OR child.restaurant_id <> parent.restaurant_id`,
    );
    if (Number(invalid.count)) throw new Error(`${table} has ${invalid.count} row(s) with missing or cross-restaurant ownership.`);
    await connection.query(`ALTER TABLE \`${table}\` MODIFY restaurant_id CHAR(36) NOT NULL`);
  }

  await backfillTenantColumn("order_items", "orders", "order_id");
  await backfillTenantColumn("order_status_history", "orders", "order_id");
  await backfillTenantColumn("payments", "bill_requests", "bill_request_id");

  const [[crossRestaurantMenuReferences]] = await connection.query(
    `SELECT COUNT(*) AS count FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
     WHERE oi.restaurant_id <> mi.restaurant_id`,
  );
  if (Number(crossRestaurantMenuReferences.count)) {
    throw new Error(`Order items contain ${crossRestaurantMenuReferences.count} cross-restaurant menu reference(s). Resolve those rows before applying tenant constraints.`);
  }

  const [itemMenuConstraints] = await connection.execute(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'order_items'
       AND REFERENCED_TABLE_NAME = 'menu_items' AND CONSTRAINT_NAME <> 'fk_order_items_restaurant_menu'`,
    [database],
  );
  for (const { CONSTRAINT_NAME: constraintName } of itemMenuConstraints) {
    const escapedName = constraintName.replaceAll("`", "``");
    await connection.query(`ALTER TABLE order_items DROP FOREIGN KEY \`${escapedName}\``);
  }
  const [restaurantMenuConstraint] = await connection.execute(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'order_items'
       AND CONSTRAINT_NAME = 'fk_order_items_restaurant_menu'
       AND REFERENCED_TABLE_NAME = 'menu_items'`,
    [database],
  );
  if (!restaurantMenuConstraint.length) {
    await connection.query(
      `ALTER TABLE order_items ADD CONSTRAINT fk_order_items_restaurant_menu
       FOREIGN KEY (restaurant_id, menu_item_id) REFERENCES menu_items(restaurant_id, id) ON DELETE RESTRICT`,
    );
  }

  const tenantIntegrityChecks = [
    ["Dining sessions and customers", `SELECT COUNT(*) AS count FROM dining_sessions s
      JOIN customers c ON c.id = s.customer_id WHERE s.restaurant_id <> c.restaurant_id`],
    ["Dining sessions and tables", `SELECT COUNT(*) AS count FROM dining_sessions s
      JOIN restaurant_tables t ON t.id = s.table_id WHERE s.restaurant_id <> t.restaurant_id`],
    ["Orders and tables", `SELECT COUNT(*) AS count FROM orders o
      JOIN restaurant_tables t ON t.id = o.table_id WHERE o.restaurant_id <> t.restaurant_id`],
    ["Orders and dining sessions", `SELECT COUNT(*) AS count FROM orders o
      JOIN dining_sessions s ON s.id = o.dining_session_id WHERE o.restaurant_id <> s.restaurant_id`],
    ["Bills and dining sessions", `SELECT COUNT(*) AS count FROM bill_requests b
      JOIN dining_sessions s ON s.id = b.dining_session_id WHERE b.restaurant_id <> s.restaurant_id`],
    ["Service requests and dining sessions", `SELECT COUNT(*) AS count FROM service_requests sr
      JOIN dining_sessions s ON s.id = sr.dining_session_id WHERE sr.restaurant_id <> s.restaurant_id`],
    ["Service requests and tables", `SELECT COUNT(*) AS count FROM service_requests sr
      JOIN restaurant_tables t ON t.id = sr.table_id WHERE sr.restaurant_id <> t.restaurant_id`],
    ["Reviews and dining sessions", `SELECT COUNT(*) AS count FROM reviews rv
      JOIN dining_sessions s ON s.id = rv.dining_session_id WHERE rv.restaurant_id <> s.restaurant_id`],
    ["Order items and orders", `SELECT COUNT(*) AS count FROM order_items oi
      JOIN orders o ON o.id = oi.order_id WHERE oi.restaurant_id <> o.restaurant_id`],
    ["Order items and menu items", `SELECT COUNT(*) AS count FROM order_items oi
      JOIN menu_items mi ON mi.id = oi.menu_item_id WHERE oi.restaurant_id <> mi.restaurant_id`],
    ["Order history and orders", `SELECT COUNT(*) AS count FROM order_status_history h
      JOIN orders o ON o.id = h.order_id WHERE h.restaurant_id <> o.restaurant_id`],
    ["Payments and bills", `SELECT COUNT(*) AS count FROM payments p
      JOIN bill_requests b ON b.id = p.bill_request_id WHERE p.restaurant_id <> b.restaurant_id`],
  ];
  for (const [relationship, query] of tenantIntegrityChecks) {
    const [[result]] = await connection.query(query);
    if (Number(result.count)) {
      throw new Error(`${relationship} contains ${result.count} cross-restaurant record(s). Resolve them before applying tenant constraints.`);
    }
  }

  for (const [table, legacyName] of [
    ["order_items", "fk_order_items_order"],
    ["order_status_history", "fk_order_history_order"],
    ["payments", "fk_payments_bill"],
  ]) {
    const [legacy] = await connection.execute(
      `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
       WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`,
      [database, table, legacyName],
    );
    if (legacy.length) await connection.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${legacyName}\``);
  }

  const tenantForeignKeys = [
    ["dining_sessions", "fk_sessions_restaurant_customer", ["restaurant_id", "customer_id"], "customers", ["restaurant_id", "id"]],
    ["dining_sessions", "fk_sessions_restaurant_table", ["restaurant_id", "table_id"], "restaurant_tables", ["restaurant_id", "id"]],
    ["orders", "fk_orders_restaurant_table", ["restaurant_id", "table_id"], "restaurant_tables", ["restaurant_id", "id"]],
    ["orders", "fk_orders_restaurant_session", ["restaurant_id", "dining_session_id"], "dining_sessions", ["restaurant_id", "id"]],
    ["bill_requests", "fk_bills_restaurant_session", ["restaurant_id", "dining_session_id"], "dining_sessions", ["restaurant_id", "id"]],
    ["service_requests", "fk_service_restaurant_session", ["restaurant_id", "dining_session_id"], "dining_sessions", ["restaurant_id", "id"]],
    ["service_requests", "fk_service_restaurant_table", ["restaurant_id", "table_id"], "restaurant_tables", ["restaurant_id", "id"]],
    ["reviews", "fk_reviews_restaurant_session", ["restaurant_id", "dining_session_id"], "dining_sessions", ["restaurant_id", "id"]],
    ["order_items", "fk_order_items_restaurant_order", ["restaurant_id", "order_id"], "orders", ["restaurant_id", "id"], "CASCADE"],
    ["order_status_history", "fk_order_history_restaurant_order", ["restaurant_id", "order_id"], "orders", ["restaurant_id", "id"], "CASCADE"],
    ["payments", "fk_payments_restaurant_bill", ["restaurant_id", "bill_request_id"], "bill_requests", ["restaurant_id", "id"], "CASCADE"],
  ];
  for (const [table, name, columns, referencedTable, referencedColumns, onDelete] of tenantForeignKeys) {
    await ensureTenantForeignKey(table, name, columns, referencedTable, referencedColumns, onDelete);
  }

  await connection.query(
    "ALTER TABLE service_requests MODIFY request_type ENUM('water','cutlery','assistance','waiter','napkins','cleaning','other') NOT NULL",
  );
  await connection.query(
    "ALTER TABLE notifications MODIFY event_type ENUM('order','service_request','bill','reservation') NOT NULL",
  );

  const [tables] = await connection.query("SHOW TABLES");
  console.log(`Database "${database}" is ready with ${tables.length} tables.`);
} catch (error) {
  console.error(`Could not create database "${database}":`, error.message);
  process.exitCode = 1;
} finally {
  if (connection) await connection.end();
}
