/**
 * Retention worker test.
 *
 * Builds a throwaway restaurant, ages records past the configured policy, then
 * boots a second API instance on port 3999 so its startup cleanup runs exactly
 * as it does on a real deployment. Verifies that:
 *   - expired orders, reviews and service requests are deleted for that restaurant
 *   - paid bills are archived before removal
 *   - an order still backing an open bill is never deleted
 *   - another restaurant's records are untouched
 *
 *   node tests/retention.mjs
 *
 * Safety: the booted instance runs cleanup for every enabled retention policy in
 * the database, so this test first parks (disables) every policy outside its own
 * scope, snapshots the job rows it could disturb, and restores all of it at the
 * end, including on Ctrl+C. It also refuses to start unless the connected
 * database is a throwaway one or AUDIT_ALLOW is set (see tests/safety.mjs).
 */
import "dotenv/config";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pool } from "../server/db.js";
import { assertThrowawayDatabase } from "./safety.mjs";

const BASE = (process.env.AUDIT_BASE_URL || "http://127.0.0.1:3001").replace(/\/$/, "");
const PORT = process.env.RETENTION_TEST_PORT || "3999";
const RUN = Date.now().toString(36);
const PASSWORD = "AuditPass!2026";
const results = [];
const restaurantIds = [];
let worker;

/* Cleanup scope: everything outside this test is parked before the worker boots
 * and put back afterwards, so the test cannot delete another restaurant's data. */
let parkedPolicies = [];
let parkedRuns = [];
let baselineRunIds = [];
let baselineHistoryIds = [];
let scopeQuarantined = false;
let scopeRestored = false;

function record(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function call(method, path, { token, body } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* text */ }
  return { status: response.status, data };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(500);
  }
  return false;
}

async function makeRestaurant(platformToken, label) {
  const suffix = `${label}-${RUN}`;
  const created = await call("POST", "/api/platform/restaurants", {
    token: platformToken,
    body: {
      name: `Retention ${label} ${RUN}`, adminName: `Retention Admin ${label}`,
      adminEmail: `retention-${suffix}@example.com`, adminPassword: PASSWORD,
      email: `retention-${suffix}@example.com`, currency: "RWF",
    },
  });
  if (created.status !== 201) throw new Error(`Could not create restaurant: HTTP ${created.status} ${JSON.stringify(created.data)}`);
  restaurantIds.push(created.data.id);
  const login = await call("POST", "/api/auth/login", { body: { email: `retention-${suffix}@example.com`, password: PASSWORD } });
  return { id: created.data.id, token: login.data.token };
}

async function addTable(restaurant, tableNumber) {
  const table = await call("POST", "/api/admin/tables", { token: restaurant.token, body: { tableNumber } });
  return table.data;
}

async function addMenuItem(restaurant) {
  const category = await call("POST", "/api/admin/categories", { token: restaurant.token, body: { name: `Retention Menu ${RUN}` } });
  const item = await call("POST", "/api/admin/items", {
    token: restaurant.token, body: { categoryId: category.data.id, name: `Retention Dish ${RUN}`, price: 20 },
  });
  return item.data;
}

/** Places an order as a guest at the given table and returns session/order ids. */
async function placeOrder(restaurant, table, item) {
  const session = await call("POST", "/api/public/session", { body: { qrId: table.qr_id } });
  if (session.status !== 201) throw new Error(`Guest session failed: HTTP ${session.status} ${JSON.stringify(session.data)}`);
  const order = await call("POST", "/api/customer/orders", {
    token: session.data.token,
    body: { idempotencyKey: randomUUID(), items: [{ menuItemId: item.id, quantity: 1 }] },
  });
  if (order.status !== 201) throw new Error(`Order failed: HTTP ${order.status} ${JSON.stringify(order.data)}`);
  return { customerToken: session.data.token, orderId: order.data.id, sessionId: session.data.session.id };
}

async function ageRows(ids) {
  if (ids.orderIds.length) {
    await pool.query("UPDATE orders SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 40 DAY) WHERE id IN (?)", [ids.orderIds]);
  }
  if (ids.sessionIds.length) {
    await pool.query("UPDATE dining_sessions SET started_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 40 DAY), status = 'completed' WHERE id IN (?)", [ids.sessionIds]);
  }
  if (ids.billIds.length) {
    await pool.query("UPDATE bill_requests SET requested_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 40 DAY) WHERE id IN (?)", [ids.billIds]);
  }
  if (ids.reviewIds.length) {
    await pool.query("UPDATE reviews SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 40 DAY) WHERE id IN (?)", [ids.reviewIds]);
  }
  if (ids.serviceRequestIds.length) {
    await pool.query("UPDATE service_requests SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 40 DAY) WHERE id IN (?)", [ids.serviceRequestIds]);
  }
}

/**
 * Narrows the worker's cleanup to this test: disables every retention policy that
 * already exists (only other restaurants' policies can, since the test's own
 * restaurants are created afterwards) and snapshots the job rows it might touch.
 */
async function quarantineRetentionScope() {
  const [policies] = await pool.query(
    `SELECT restaurant_id, category, retention_days
       FROM retention_policies
      WHERE enabled = TRUE AND retention_days IS NOT NULL`,
  );
  const [runs] = await pool.query(
    "SELECT id, status, error_message, finished_at FROM retention_job_runs WHERE status = 'running'",
  );

  parkedPolicies = policies.map((row) => ({
    restaurantId: row.restaurant_id,
    category: row.category,
    retentionDays: row.retention_days,
  }));
  parkedRuns = runs.map((row) => ({
    id: row.id,
    status: row.status,
    errorMessage: row.error_message,
    finishedAt: row.finished_at,
  }));
  scopeQuarantined = true;

  await pool.query("UPDATE retention_policies SET enabled = FALSE WHERE enabled = TRUE");
  console.log(`   parked ${parkedPolicies.length} retention policy row(s) owned by other restaurants`);
}

/** Puts the parked policies, job rows and job history back exactly as found. */
async function restoreRetentionScope() {
  if (scopeRestored || !scopeQuarantined) return;
  scopeRestored = true;
  let restored = 0;
  for (const policy of parkedPolicies) {
    try {
      await pool.execute(
        `UPDATE retention_policies SET enabled = TRUE, retention_days = ?
          WHERE restaurant_id = ? AND category = ?`,
        [policy.retentionDays, policy.restaurantId, policy.category],
      );
      restored += 1;
    } catch (error) {
      console.warn("restore policy:", policy.restaurantId, policy.category, error.code);
    }
  }
  for (const run of parkedRuns) {
    try {
      await pool.execute(
        "UPDATE retention_job_runs SET status = ?, error_message = ?, finished_at = ? WHERE id = ?",
        [run.status, run.errorMessage, run.finishedAt, run.id],
      );
    } catch (error) {
      console.warn("restore job run:", run.id, error.code);
    }
  }
  if (restored) console.log(`   restored ${restored} parked retention policy row(s)`);
}

/**
 * Records exactly which job rows exist just before the worker boots, so its own
 * rows can be told apart without comparing timestamps across time zones.
 */
async function markWorkerBaseline() {
  const [runs] = await pool.query("SELECT id FROM retention_job_runs");
  const [history] = await pool.query("SELECT id FROM retention_history");
  baselineRunIds = runs.map((row) => row.id);
  baselineHistoryIds = history.map((row) => row.id);
}

/** Job rows that did not exist before the worker booted. */
async function workerRunRows() {
  const [rows] = baselineRunIds.length
    ? await pool.query(
      `SELECT id, categories_processed FROM retention_job_runs WHERE id NOT IN (${baselineRunIds.map(() => "?").join(",")})`,
      baselineRunIds,
    )
    : await pool.query("SELECT id, categories_processed FROM retention_job_runs");
  return rows;
}

/** History rows the worker wrote, with the restaurant they belong to. */
async function workerHistoryRows() {
  const [rows] = baselineHistoryIds.length
    ? await pool.query(
      `SELECT id, restaurant_id, category FROM retention_history WHERE id NOT IN (${baselineHistoryIds.map(() => "?").join(",")})`,
      baselineHistoryIds,
    )
    : await pool.query("SELECT id, restaurant_id, category FROM retention_history");
  return rows;
}

/** Removes only the job rows this test's worker created, leaving earlier runs intact. */
async function removeTestRunRows() {
  try {
    for (const run of await workerRunRows()) {
      await pool.execute("DELETE FROM retention_job_runs WHERE id = ?", [run.id]);
    }
  } catch (error) {
    console.warn("cleanup: retention_job_runs", error.code);
  }
}

async function cleanup() {
  if (worker && !worker.killed) worker.kill();
  await removeTestRestaurants();
  await removeTestRunRows();
  await restoreRetentionScope();
}

async function removeTestRestaurants() {
  if (!restaurantIds.length) return;
  const ph = restaurantIds.map(() => "?").join(",");
  const statements = [
    `DELETE FROM payments WHERE restaurant_id IN (${ph})`,
    `DELETE FROM billing_retention_archive WHERE restaurant_id IN (${ph})`,
    `DELETE FROM retention_history WHERE restaurant_id IN (${ph})`,
    `DELETE FROM retention_policies WHERE restaurant_id IN (${ph})`,
    `DELETE FROM notification_receipts WHERE restaurant_id IN (${ph})`,
    `DELETE FROM notifications WHERE restaurant_id IN (${ph})`,
    `DELETE FROM reviews WHERE restaurant_id IN (${ph})`,
    `DELETE FROM bill_requests WHERE restaurant_id IN (${ph})`,
    `DELETE FROM order_items WHERE restaurant_id IN (${ph})`,
    `DELETE FROM order_status_history WHERE restaurant_id IN (${ph})`,
    `DELETE FROM orders WHERE restaurant_id IN (${ph})`,
    `DELETE FROM service_requests WHERE restaurant_id IN (${ph})`,
    `DELETE FROM audit_logs WHERE restaurant_id IN (${ph})`,
    `DELETE FROM dining_sessions WHERE restaurant_id IN (${ph})`,
    `DELETE FROM customers WHERE restaurant_id IN (${ph})`,
    `DELETE FROM restaurant_tables WHERE restaurant_id IN (${ph})`,
    `DELETE FROM menu_items WHERE restaurant_id IN (${ph})`,
    `DELETE FROM menu_categories WHERE restaurant_id IN (${ph})`,
    `DELETE FROM users WHERE restaurant_id IN (${ph})`,
    `DELETE FROM restaurants WHERE id IN (${ph})`,
  ];
  for (const statement of statements) {
    try { await pool.query(statement, restaurantIds); } catch (error) { console.warn("cleanup:", error.code); }
  }
}

async function main() {
  let target;
  try {
    target = await assertThrowawayDatabase(pool, "The retention suite");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  await quarantineRetentionScope();
  record("Cleanup scope narrowed to this test before the worker boots", true,
    `${parkedPolicies.length} foreign policy row(s) parked, restored on exit`);

  const platformLogin = await call("POST", "/api/auth/login", { body: { email: "admin@dineanddash.local", password: "DineDash!2026" } });
  const platformToken = platformLogin.data?.token;
  if (!platformToken) throw new Error("Platform Admin sign-in failed; set up the demo admin first (npm run db:seed).");

  const subject = await makeRestaurant(platformToken, "subject");
  const control = await makeRestaurant(platformToken, "control");
  const item = await addMenuItem(subject);

  /* Aged, billable visit: order -> bill -> paid (session completed) -> review. */
  const paidTable = await addTable(subject, "R1");
  const paidVisit = await placeOrder(subject, paidTable, item);
  // Service requests are only accepted while the visit is open, so send it first.
  const serviceRequest = await call("POST", "/api/customer/service-requests", { token: paidVisit.customerToken, body: { requestType: "water" } });
  const bill = await call("POST", "/api/customer/bill", { token: paidVisit.customerToken, body: { tipPercent: 0 } });
  await call("PATCH", `/api/admin/bills/${bill.data.id}/status`, { token: subject.token, body: { status: "paid", paymentMethod: "cash" } });
  const review = await call("POST", "/api/customer/reviews", {
    token: paidVisit.customerToken,
    body: { foodRating: 4, serviceRating: 4, accuracyRating: 4, waitingRating: 4, overallRating: 4, comments: "Retention test", anonymous: true },
  });

  /* Aged visit whose bill is still open: its order must survive. */
  const openTable = await addTable(subject, "R2");
  const openVisit = await placeOrder(subject, openTable, item);
  const openBill = await call("POST", "/api/customer/bill", { token: openVisit.customerToken, body: { tipPercent: 0 } });

  /* Control restaurant: same aged data, retention never enabled. */
  const controlItem = await addMenuItem(control);
  const controlTable = await addTable(control, "C1");
  const controlVisit = await placeOrder(control, controlTable, controlItem);
  const controlBill = await call("POST", "/api/customer/bill", { token: controlVisit.customerToken, body: { tipPercent: 0 } });
  await call("PATCH", `/api/admin/bills/${controlBill.data.id}/status`, { token: control.token, body: { status: "paid", paymentMethod: "cash" } });

  await ageRows({
    orderIds: [paidVisit.orderId, openVisit.orderId, controlVisit.orderId],
    sessionIds: [paidVisit.sessionId, openVisit.sessionId, controlVisit.sessionId],
    billIds: [bill.data.id, openBill.data.id, controlBill.data.id],
    reviewIds: [review.data?.id].filter(Boolean),
    serviceRequestIds: [serviceRequest.data?.id].filter(Boolean),
  });

  const policy = { enabled: true, retentionDays: 30 };
  for (const category of ["orders", "reviews", "service_requests", "billing"]) {
    const applied = await call("PATCH", `/api/admin/retention/${category}`, { token: subject.token, body: policy });
    if (applied.status !== 200) throw new Error(`Could not set ${category} policy: HTTP ${applied.status}`);
  }
  record("Retention policies accepted for all categories", true);

  /* Deterministic scope: prove nothing outside this test can be cleaned up. */
  const scope = restaurantIds.map(() => "?").join(",");
  const [foreignEnabled] = await pool.execute(
    `SELECT COUNT(*) AS count FROM retention_policies
      WHERE enabled = TRUE AND restaurant_id NOT IN (${scope})`,
    restaurantIds,
  );
  const [enabledHere] = await pool.execute(
    `SELECT COUNT(*) AS count FROM retention_policies
      WHERE enabled = TRUE AND restaurant_id IN (${scope})`,
    restaurantIds,
  );
  record("No other restaurant's retention policy is enabled at worker boot",
    Number(foreignEnabled[0].count) === 0, `${foreignEnabled[0].count} foreign enabled policy row(s)`);
  record("Worker scope is exactly this test's four policies",
    Number(enabledHere[0].count) === 4, `${enabledHere[0].count} enabled policy row(s) in scope`);
  await markWorkerBaseline();

  /* Boot a second instance: its startup cleanup is the production code path. */
  worker = spawn(process.execPath, ["server/index.js"], {
    // Pin the verified database so the worker cannot start against a different one.
    env: { ...process.env, PORT, NODE_ENV: "development", DATABASE_NAME: target.name },
    stdio: ["ignore", "pipe", "pipe"],
  });
  worker.stdout.on("data", (chunk) => {
    const text = String(chunk).trim();
    if (text) console.log(`   [worker] ${text}`);
  });
  worker.stderr.on("data", (chunk) => console.log(`   [worker:err] ${String(chunk).trim()}`));

  const ready = await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok; } catch { return false; }
  }, 45000);
  record("Retention worker instance started", ready);

  const ran = await waitFor(async () => {
    const [[row]] = await pool.execute("SELECT COUNT(*) AS count FROM retention_history WHERE restaurant_id = ?", [subject.id]);
    return Number(row.count) >= 4;
  }, 60000);
  record("Cleanup ran and logged history for the restaurant", ran);

  /* The worker's own rows must stay inside this test's restaurants. */
  const touched = await workerHistoryRows();
  const stray = touched.filter((row) => !restaurantIds.includes(row.restaurant_id));
  record("Worker wrote retention history only for this test's restaurants",
    stray.length === 0, `${stray.length} row(s) referenced other restaurants`);

  await sleep(3000);

  const [agedOrder] = await pool.execute("SELECT id FROM orders WHERE id = ?", [paidVisit.orderId]);
  record("Expired order deleted", agedOrder.length === 0);
  const [openOrder] = await pool.execute("SELECT id FROM orders WHERE id = ?", [openVisit.orderId]);
  record("Order backing an open bill is preserved", openOrder.length === 1);
  const [openBillRow] = await pool.execute("SELECT id FROM bill_requests WHERE id = ?", [openBill.data.id]);
  record("Open bill itself is preserved", openBillRow.length === 1);
  const [agedReview] = await pool.execute("SELECT id FROM reviews WHERE id = ?", [review.data?.id || null]);
  record("Expired review deleted", Boolean(review.data?.id) && agedReview.length === 0);
  const [agedRequest] = await pool.execute("SELECT id FROM service_requests WHERE id = ?", [serviceRequest.data?.id || null]);
  record("Expired service request deleted", Boolean(serviceRequest.data?.id) && agedRequest.length === 0);
  const [paidBill] = await pool.execute("SELECT id FROM bill_requests WHERE id = ?", [bill.data.id]);
  const [archive] = await pool.execute("SELECT id, bill_snapshot FROM billing_retention_archive WHERE source_bill_id = ?", [bill.data.id]);
  record("Paid bill archived before removal", archive.length === 1 && paidBill.length === 0);
  record("Archive keeps the bill totals", archive.length === 1 && Number(JSON.parse(archive[0].bill_snapshot).total) === 20);

  const [controlOrder] = await pool.execute("SELECT id FROM orders WHERE id = ?", [controlVisit.orderId]);
  const [controlBillRow] = await pool.execute("SELECT id FROM bill_requests WHERE id = ?", [controlBill.data.id]);
  record("Control restaurant records untouched", controlOrder.length === 1 && controlBillRow.length === 1);

  const [otherHistory] = await pool.execute("SELECT COUNT(*) AS count FROM retention_history WHERE restaurant_id = ?", [control.id]);
  record("Control restaurant has no retention history", Number(otherHistory[0].count) === 0);

  const [stale] = await pool.execute("SELECT COUNT(*) AS count FROM retention_job_runs WHERE status = 'running' AND started_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR)");
  record("No stale 'running' job rows remain", Number(stale[0].count) === 0);
}

/* Ctrl+C must still restore the parked policies and remove the test data. */
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    console.log(`\n${signal} received: removing test data and restoring the retention scope…`);
    cleanup()
      .catch((error) => console.warn("cleanup:", error.message))
      .finally(() => process.exit(130));
  });
}

try {
  await main();
} catch (error) {
  console.error("Retention test crashed:", error);
  process.exitCode = 1;
} finally {
  await cleanup().catch(() => {});
  await pool.end();
  const failed = results.filter((row) => !row.ok).length;
  console.log(`\n${results.length - failed}/${results.length} retention checks passed.`);
  if (failed) process.exitCode = 1;
}
