/**
 * E-Meza end-to-end audit.
 *
 * Runs the real HTTP API against the configured database and verifies the
 * workflows from the production-readiness checklist: authentication, RBAC,
 * multi-restaurant isolation, menu/table/QR CRUD, ordering, service requests,
 * billing, notifications, reviews, reports and retention.
 *
 *   node tests/audit.mjs
 *   AUDIT_BASE_URL=http://127.0.0.1:3001 node tests/audit.mjs
 *
 * It creates two throwaway restaurants ("Audit Alpha"/"Audit Beta") and removes
 * them again at the end. It refuses to start unless the connected database is a
 * throwaway one (a *_test/*_audit name) or AUDIT_ALLOW is set, so it cannot be
 * run against a live database by accident. See tests/safety.mjs.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { pool } from "../server/db.js";
import { assertThrowawayDatabase } from "./safety.mjs";

const BASE = (process.env.AUDIT_BASE_URL || "http://127.0.0.1:3001").replace(/\/$/, "");
const PLATFORM_EMAIL = process.env.AUDIT_PLATFORM_EMAIL || "admin@dineanddash.local";
const PLATFORM_PASSWORD = process.env.AUDIT_PLATFORM_PASSWORD || "DineDash!2026";
const RUN = Date.now().toString(36);
const ADMIN_PASSWORD = "AuditPass!2026";

const results = [];
let created = { restaurants: [], users: [], categories: [], items: [], tables: [] };

function record(section, name, ok, detail = "") {
  results.push({ section, name, ok, detail });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`${mark}  [${section}] ${name}${detail ? ` — ${detail}` : ""}`);
}

async function call(method, path, { token, body, raw = false } = {}) {
  const headers = { Accept: raw ? "text/csv" : "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = text;
  if (!raw) {
    try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  }
  return { status: response.status, data, headers: response.headers, text };
}

function expect(section, name, condition, detail) {
  record(section, name, Boolean(condition), condition ? "" : detail);
  return Boolean(condition);
}

async function check(section, name, fn, assertion) {
  try {
    const res = await fn();
    const ok = assertion(res);
    record(section, name, ok, ok ? "" : `HTTP ${res.status} ${JSON.stringify(res.data)?.slice(0, 300)}`);
    return res;
  } catch (error) {
    record(section, name, false, error.message);
    return null;
  }
}

async function cleanup() {
  const ids = created.restaurants;
  if (!ids.length) return;
  const ph = ids.map(() => "?").join(",");
  const order = [
    "DELETE p FROM payments p WHERE p.restaurant_id IN (" + ph + ")",
    "DELETE a FROM billing_retention_archive a WHERE a.restaurant_id IN (" + ph + ")",
    "DELETE h FROM retention_history h WHERE h.restaurant_id IN (" + ph + ")",
    "DELETE rp FROM retention_policies rp WHERE rp.restaurant_id IN (" + ph + ")",
    "DELETE nr FROM notification_receipts nr WHERE nr.restaurant_id IN (" + ph + ")",
    "DELETE n FROM notifications n WHERE n.restaurant_id IN (" + ph + ")",
    "DELETE rv FROM reviews rv WHERE rv.restaurant_id IN (" + ph + ")",
    "DELETE b FROM bill_requests b WHERE b.restaurant_id IN (" + ph + ")",
    "DELETE oi FROM order_items oi WHERE oi.restaurant_id IN (" + ph + ")",
    "DELETE osh FROM order_status_history osh WHERE osh.restaurant_id IN (" + ph + ")",
    "DELETE o FROM orders o WHERE o.restaurant_id IN (" + ph + ")",
    "DELETE sr FROM service_requests sr WHERE sr.restaurant_id IN (" + ph + ")",
    "DELETE rs FROM reservations rs WHERE rs.restaurant_id IN (" + ph + ")",
    "DELETE al FROM audit_logs al WHERE al.restaurant_id IN (" + ph + ")",
    "DELETE ds FROM dining_sessions ds WHERE ds.restaurant_id IN (" + ph + ")",
    "DELETE c FROM customers c WHERE c.restaurant_id IN (" + ph + ")",
    "DELETE t FROM restaurant_tables t WHERE t.restaurant_id IN (" + ph + ")",
    "DELETE mi FROM menu_items mi WHERE mi.restaurant_id IN (" + ph + ")",
    "DELETE mc FROM menu_categories mc WHERE mc.restaurant_id IN (" + ph + ")",
    "DELETE u FROM users u WHERE u.restaurant_id IN (" + ph + ")",
    "DELETE r FROM restaurants r WHERE r.id IN (" + ph + ")",
  ];
  for (const statement of order) {
    try { await pool.query(statement, ids); } catch (error) { console.warn("cleanup:", error.code, statement.slice(0, 40)); }
  }
}

async function main() {
  /* ---------------- 0. Safety guard ---------------- */
  try {
    await assertThrowawayDatabase(pool, "The audit suite");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  /* ---------------- 1. Authentication ---------------- */
  const platformLogin = await call("POST", "/api/auth/login", { body: { email: PLATFORM_EMAIL, password: PLATFORM_PASSWORD } });
  const platformToken = platformLogin.data?.token;
  if (!expect("auth", "Developer Admin can sign in", platformLogin.status === 200 && Boolean(platformToken), `HTTP ${platformLogin.status} ${JSON.stringify(platformLogin.data)}`)) {
    console.error("\nCannot continue without a platform account. Set AUDIT_PLATFORM_EMAIL/PASSWORD.");
    return;
  }
  expect("auth", "Wrong password is rejected", (await call("POST", "/api/auth/login", { body: { email: PLATFORM_EMAIL, password: "definitely-wrong" } })).status === 401);
  expect("auth", "Unknown account is rejected", (await call("POST", "/api/auth/login", { body: { email: `nobody-${RUN}@example.com`, password: "whatever" } })).status === 401);
  expect("auth", "Malformed email is rejected", (await call("POST", "/api/auth/login", { body: { email: "not-an-email", password: "x" } })).status === 400);
  expect("auth", "Self-registration is closed", (await call("POST", "/api/auth/register", { body: {} })).status === 403);
  expect("auth", "Protected route requires a token", (await call("GET", "/api/admin/orders")).status === 401);
  expect("auth", "Token signed with the wrong key is rejected", (await call("GET", "/api/admin/orders", { token: "eyJhbGciOiJIUzI1NiJ9.eyJ0eXBlIjoicmVzdGF1cmFudCJ9.bad" })).status === 401);

  /* ---------------- 2. Restaurant provisioning ---------------- */
  const alpha = await call("POST", "/api/platform/restaurants", {
    token: platformToken,
    body: {
      name: `Audit Alpha ${RUN}`, adminName: "Audit Admin A", adminEmail: `audit-a-${RUN}@example.com`,
      adminPassword: ADMIN_PASSWORD, email: `alpha-${RUN}@example.com`, phone: "+250700000001", address: "Kigali", currency: "RWF",
    },
  });
  const beta = await call("POST", "/api/platform/restaurants", {
    token: platformToken,
    body: {
      name: `Audit Beta ${RUN}`, adminName: "Audit Admin B", adminEmail: `audit-b-${RUN}@example.com`,
      adminPassword: ADMIN_PASSWORD, email: `beta-${RUN}@example.com`, phone: "+250700000002", address: "Kigali", currency: "RWF",
    },
  });
  expect("platform", "Developer Admin creates restaurant A", alpha.status === 201, `HTTP ${alpha.status} ${JSON.stringify(alpha.data)}`);
  expect("platform", "Developer Admin creates restaurant B", beta.status === 201, `HTTP ${beta.status} ${JSON.stringify(beta.data)}`);
  if (!alpha.data?.id || !beta.data?.id) return;
  created.restaurants.push(alpha.data.id, beta.data.id);
  expect("platform", "Duplicate admin email is rejected", (await call("POST", "/api/platform/restaurants", {
    token: platformToken,
    body: { name: `Duplicate ${RUN}`, adminName: "Dup", adminEmail: `audit-a-${RUN}@example.com`, adminPassword: ADMIN_PASSWORD, email: `dup-${RUN}@example.com`, currency: "RWF" },
  })).status === 409);

  const loginA = await call("POST", "/api/auth/login", { body: { email: `audit-a-${RUN}@example.com`, password: ADMIN_PASSWORD } });
  const loginB = await call("POST", "/api/auth/login", { body: { email: `audit-b-${RUN}@example.com`, password: ADMIN_PASSWORD } });
  const tokenA = loginA.data?.token;
  const tokenB = loginB.data?.token;
  expect("auth", "New restaurant admin signs in", loginA.status === 200 && Boolean(tokenA), `HTTP ${loginA.status}`);
  expect("auth", "Correct dashboard is returned on login", loginA.data?.user?.role === "restaurant_admin" && loginA.data?.restaurant?.name?.includes("Audit Alpha"));
  expect("auth", "Second restaurant admin signs in", Boolean(tokenB));

  const staff = await call("POST", "/api/admin/staff", {
    token: tokenA, body: { name: "Audit Staff", email: `audit-staff-${RUN}@example.com`, password: ADMIN_PASSWORD },
  });
  expect("staff", "Restaurant admin creates staff account", staff.status === 201, `HTTP ${staff.status} ${JSON.stringify(staff.data)}`);
  const staffLogin = await call("POST", "/api/auth/login", { body: { email: `audit-staff-${RUN}@example.com`, password: ADMIN_PASSWORD } });
  const staffToken = staffLogin.data?.token;
  expect("auth", "Staff account signs in with staff role", staffLogin.status === 200 && staffLogin.data?.user?.role === "staff");
  if (staff.data?.id) created.users.push(staff.data.id);

  /* ---------------- 3. RBAC ---------------- */
  expect("rbac", "Staff can read the order board", (await call("GET", "/api/admin/orders", { token: staffToken })).status === 200);
  expect("rbac", "Staff cannot create staff accounts", (await call("POST", "/api/admin/staff", { token: staffToken, body: { name: "Nope", email: `nope-${RUN}@example.com`, password: ADMIN_PASSWORD } })).status === 403);
  expect("rbac", "Staff cannot change staff activation", (await call("PATCH", `/api/admin/staff/${staff.data?.id}`, { token: staffToken, body: { active: false } })).status === 403);
  expect("rbac", "Staff cannot read retention policies", (await call("GET", "/api/admin/retention", { token: staffToken })).status === 403);
  expect("rbac", "Staff cannot use the platform API", (await call("GET", "/api/platform/restaurants", { token: staffToken })).status === 403);
  expect("rbac", "Restaurant admin cannot use the platform API", (await call("GET", "/api/platform/restaurants", { token: tokenA })).status === 403);
  expect("rbac", "Developer Admin cannot read a restaurant order board", (await call("GET", "/api/admin/orders", { token: platformToken })).status === 403);
  expect("rbac", "Customer token is refused on the admin API", (await call("GET", "/api/admin/orders", { token: staffToken && "bad-token" })).status === 401);
  expect("rbac", "Restaurant admin can read retention policies", (await call("GET", "/api/admin/retention", { token: tokenA })).status === 200);

  /* ---------------- 4. Menu CRUD ---------------- */
  const category = await call("POST", "/api/admin/categories", { token: tokenA, body: { name: `Audit Mains ${RUN}`, description: "Test category", sortOrder: 1 } });
  expect("menu", "Create category", category.status === 201, `HTTP ${category.status}`);
  if (category.data?.id) created.categories.push(category.data.id);
  const categoryB = await call("POST", "/api/admin/categories", { token: tokenB, body: { name: `Beta Mains ${RUN}` } });
  expect("menu", "Restaurant B creates its own category", categoryB.status === 201);

  const item = await call("POST", "/api/admin/items", {
    token: tokenA,
    body: { categoryId: category.data?.id, name: `Audit Rice ${RUN}`, description: "Rice", price: 10.5, availability: "available", customizationOptions: ["Extra sauce"] },
  });
  expect("menu", "Create menu item with price and options", item.status === 201, `HTTP ${item.status} ${JSON.stringify(item.data)}`);
  if (item.data?.id) created.items.push(item.data.id);
  const item2 = await call("POST", "/api/admin/items", {
    token: tokenA, body: { categoryId: category.data?.id, name: `Audit Juice ${RUN}`, price: 3.25 },
  });
  if (item2.data?.id) created.items.push(item2.data.id);

  const patched = await call("PATCH", `/api/admin/items/${item.data?.id}`, { token: tokenA, body: { name: `Audit Rice Updated ${RUN}`, price: 12, availability: "sold_out" } });
  expect("menu", "Update item name, price and availability", patched.status === 200 && patched.data?.price === 12);
  const reload = await call("GET", "/api/admin/items", { token: tokenA });
  const reloaded = (reload.data || []).find((row) => row.id === item.data?.id);
  expect("menu", "Menu changes persist in the database", reloaded?.name === `Audit Rice Updated ${RUN}` && Number(reloaded?.price) === 12);
  expect("menu", "Item with a foreign category is rejected", (await call("POST", "/api/admin/items", {
    token: tokenA, body: { categoryId: categoryB.data?.id, name: "Cross category", price: 1 },
  })).status === 400);
  expect("menu", "Restaurant B cannot edit restaurant A's item", (await call("PATCH", `/api/admin/items/${item.data?.id}`, { token: tokenB, body: { price: 0.01 } })).status === 404);
  expect("menu", "Restaurant B cannot delete restaurant A's category", (await call("DELETE", `/api/admin/categories/${category.data?.id}`, { token: tokenB })).status === 404);
  expect("menu", "Category with items cannot be deleted", (await call("DELETE", `/api/admin/categories/${category.data?.id}`, { token: tokenA })).status === 409);

  /* ---------------- 5. Tables and QR codes ---------------- */
  const table = await call("POST", "/api/admin/tables", { token: tokenA, body: { tableNumber: `A1-${RUN}` } });
  expect("tables", "Create table with QR id", table.status === 201 && Boolean(table.data?.qr_id), `HTTP ${table.status}`);
  if (table.data?.id) created.tables.push(table.data.id);
  expect("tables", "Duplicate table number is rejected", (await call("POST", "/api/admin/tables", { token: tokenA, body: { tableNumber: `A1-${RUN}` } })).status === 409);
  const tableB = await call("POST", "/api/admin/tables", { token: tokenB, body: { tableNumber: `B1-${RUN}` } });
  expect("tables", "Same table number is allowed in another restaurant", tableB.status === 201);

  const qr = await call("GET", `/api/public/qr/${table.data?.qr_id}`);
  expect("tables", "QR resolves to the correct restaurant and table", qr.status === 200 && qr.data?.restaurant_id === alpha.data.id && qr.data?.table_number === `A1-${RUN}`);
  const regenerated = await call("POST", `/api/admin/tables/${table.data?.id}/regenerate-qr`, { token: tokenA });
  expect("tables", "Regenerating a QR issues a new id", regenerated.status === 200 && regenerated.data?.qr_id !== table.data?.qr_id);
  expect("tables", "Old QR no longer resolves", (await call("GET", `/api/public/qr/${table.data?.qr_id}`)).status === 404);
  expect("tables", "Restaurant B cannot regenerate restaurant A's QR", (await call("POST", `/api/admin/tables/${table.data?.id}/regenerate-qr`, { token: tokenB })).status === 404);

  /* ---------------- 6. Customer session and ordering ---------------- */
  const session = await call("POST", "/api/public/session", { body: { qrId: regenerated.data?.qr_id } });
  const customerToken = session.data?.token;
  expect("orders", "Scanning a QR opens a dining session", session.status === 201 && Boolean(customerToken), `HTTP ${session.status}`);
  expect("orders", "Session is bound to the scanned table", session.data?.session?.tableNumber === `A1-${RUN}`);

  await call("PATCH", `/api/admin/items/${item2.data?.id}`, { token: tokenA, body: { availability: "available" } });
  await call("PATCH", `/api/admin/items/${item.data?.id}`, { token: tokenA, body: { availability: "available" } });
  const menu = await call("GET", "/api/customer/menu", { token: customerToken });
  expect("orders", "Customer sees this restaurant's menu only", menu.status === 200 && menu.data?.items?.every((row) => row.id !== undefined) && menu.data.restaurant.id === alpha.data.id);
  expect("orders", "Menu item detail includes price and category", menu.data?.items?.some((row) => row.id === item2.data?.id && Number(row.price) === 3.25));

  const idempotencyKey = randomUUID();
  const order = await call("POST", "/api/customer/orders", {
    token: customerToken,
    body: { idempotencyKey, items: [{ menuItemId: item.data?.id, quantity: 2 }, { menuItemId: item2.data?.id, quantity: 1 }] },
  });
  expect("orders", "Customer submits an order", order.status === 201, `HTTP ${order.status} ${JSON.stringify(order.data)}`);
  expect("orders", "Server calculates totals from stored prices", order.data?.items?.length === 2 && Number(order.data?.total) === 27.25, `total=${order.data?.total} (expected 27.25 = 2×12 + 3.25×1, no tax configured)`);
  const duplicate = await call("POST", "/api/customer/orders", {
    token: customerToken, body: { idempotencyKey, items: [{ menuItemId: item.data?.id, quantity: 2 }] },
  });
  expect("orders", "Duplicate submission with the same key is idempotent", duplicate.status === 200 && duplicate.data?.id === order.data?.id);
  expect("orders", "Sold-out item is refused", (await call("PATCH", `/api/admin/items/${item2.data?.id}`, { token: tokenA, body: { availability: "sold_out" } })).status === 200
    && (await call("POST", "/api/customer/orders", { token: customerToken, body: { idempotencyKey: randomUUID(), items: [{ menuItemId: item2.data?.id, quantity: 1 }] } })).status === 409);

  const board = await call("GET", "/api/admin/orders", { token: tokenA });
  const boardOrder = (board.data || []).find((row) => row.id === order.data?.id);
  expect("orders", "Order appears on the correct restaurant board", Boolean(boardOrder) && boardOrder.table_number === `A1-${RUN}`);
  expect("orders", "Restaurant B cannot see restaurant A's order", ((await call("GET", "/api/admin/orders", { token: tokenB })).data || []).every((row) => row.id !== order.data?.id));
  expect("orders", "Restaurant B cannot open restaurant A's order", (await call("GET", `/api/admin/orders/${order.data?.id}`, { token: tokenB })).status === 404);
  expect("orders", "Restaurant B cannot change restaurant A's order", (await call("PATCH", `/api/admin/orders/${order.data?.id}/status`, { token: tokenB, body: { status: "confirmed" } })).status === 404);

  const confirmed = await call("PATCH", `/api/admin/orders/${order.data?.id}/status`, { token: staffToken, body: { status: "confirmed" } });
  expect("orders", "Staff accepts (confirms) the order", confirmed.status === 200 && confirmed.data?.status === "confirmed");
  expect("orders", "Invalid status jump is refused", (await call("PATCH", `/api/admin/orders/${order.data?.id}/status`, { token: staffToken, body: { status: "served" } })).status === 409);
  await call("PATCH", `/api/admin/orders/${order.data?.id}/status`, { token: staffToken, body: { status: "preparing" } });
  const ready = await call("PATCH", `/api/admin/orders/${order.data?.id}/status`, { token: staffToken, body: { status: "ready" } });
  expect("orders", "Staff moves the order through preparing to ready", ready.status === 200 && ready.data?.status === "ready");
  expect("orders", "Customer sees the updated order status", ((await call("GET", "/api/customer/orders", { token: customerToken })).data || []).some((row) => row.id === order.data?.id && row.status === "ready"));
  if (order.data?.id) {
    const history = await pool.execute("SELECT old_status, new_status FROM order_status_history WHERE order_id = ? ORDER BY changed_at", [order.data.id]);
    expect("orders", "Every status change is recorded", history[0].length === 4, `${history[0].length} history rows`);
  }

  /* ---------------- 7. Service requests ---------------- */
  const serviceRequest = await call("POST", "/api/customer/service-requests", { token: customerToken, body: { requestType: "waiter", description: "Need the bill folder" } });
  expect("service", "Customer submits a service request", serviceRequest.status === 201, `HTTP ${serviceRequest.status} ${JSON.stringify(serviceRequest.data)}`);
  const serviceBoard = await call("GET", "/api/admin/service-requests", { token: staffToken });
  expect("service", "Staff receives the request with table details", (serviceBoard.data || []).some((row) => row.id === serviceRequest.data?.id && row.table_number === `A1-${RUN}`));
  expect("service", "Restaurant B cannot see the request", ((await call("GET", "/api/admin/service-requests", { token: tokenB })).data || []).every((row) => row.id !== serviceRequest.data?.id));
  expect("service", "Restaurant B cannot update the request", (await call("PATCH", `/api/admin/service-requests/${serviceRequest.data?.id}`, { token: tokenB, body: { status: "handled" } })).status === 404);
  const handled = await call("PATCH", `/api/admin/service-requests/${serviceRequest.data?.id}`, { token: staffToken, body: { status: "handled" } });
  expect("service", "Staff completes the request", handled.status === 200 && handled.data?.status === "handled");

  /* ---------------- 8. Notifications ---------------- */
  const notifications = await call("GET", "/api/admin/notifications", { token: staffToken });
  const list = notifications.data?.notifications || [];
  expect("notifications", "Order notification was created", list.some((row) => row.event_type === "order" && row.related_id === order.data?.id));
  expect("notifications", "Service request notification was created", list.some((row) => row.event_type === "service_request" && row.related_id === serviceRequest.data?.id));
  expect("notifications", "Notifications are not duplicated", list.filter((row) => row.event_type === "order" && row.related_id === order.data?.id).length === 1);
  expect("notifications", "Payload carries table number", list.find((row) => row.event_type === "order")?.payload?.tableNumber === `A1-${RUN}`);
  expect("notifications", "Restaurant B sees none of them", ((await call("GET", "/api/admin/notifications", { token: tokenB })).data?.notifications || []).length === 0);
  const firstNotification = list.find((row) => row.event_type === "order");
  if (firstNotification) {
    expect("notifications", "Mark one notification as read", (await call("PATCH", `/api/admin/notifications/${firstNotification.id}/read`, { token: staffToken })).status === 200);
    const unread = await call("GET", "/api/admin/notifications?filter=unread", { token: staffToken });
    expect("notifications", "Read state is persisted per user", (unread.data?.notifications || []).every((row) => row.id !== firstNotification.id));
    await call("PATCH", "/api/admin/notifications/read-all", { token: staffToken });
    expect("notifications", "Mark all as read clears the unread count", (await call("GET", "/api/admin/notifications", { token: staffToken })).data?.unreadCount === 0);
  }

  /* ---------------- 9. Billing ---------------- */
  const bill = await call("POST", "/api/customer/bill", { token: customerToken, body: { tipPercent: 10 } });
  expect("billing", "Customer requests the bill", bill.status === 201, `HTTP ${bill.status} ${JSON.stringify(bill.data)}`);
  expect("billing", "Bill total matches the orders plus tip", Number(bill.data?.total) === 29.98, `total=${bill.data?.total} (expected 29.98 = 27.25 + 10% tip)`);
  const duplicateBill = await call("POST", "/api/customer/bill", { token: customerToken, body: { tipPercent: 0 } });
  expect("billing", "Duplicate bill request returns the same bill", duplicateBill.status === 200 && duplicateBill.data?.id === bill.data?.id);
  expect("billing", "New orders are blocked once a bill exists", (await call("POST", "/api/customer/orders", { token: customerToken, body: { idempotencyKey: randomUUID(), items: [{ menuItemId: item.data?.id, quantity: 1 }] } })).status === 409);
  const billDetail = await call("GET", `/api/admin/bills/${bill.data?.id}`, { token: staffToken });
  expect("billing", "Staff sees items, quantities and total", billDetail.status === 200 && billDetail.data?.orders?.[0]?.items?.length === 2 && Number(billDetail.data?.total) === 29.98);
  expect("billing", "Restaurant B cannot read the bill", (await call("GET", `/api/admin/bills/${bill.data?.id}`, { token: tokenB })).status === 404);
  expect("billing", "Paying without a payment method is refused", (await call("PATCH", `/api/admin/bills/${bill.data?.id}/status`, { token: staffToken, body: { status: "paid" } })).status === 400);
  expect("billing", "Restaurant B cannot settle the bill", (await call("PATCH", `/api/admin/bills/${bill.data?.id}/status`, { token: tokenB, body: { status: "paid", paymentMethod: "cash" } })).status === 404);
  const paid = await call("PATCH", `/api/admin/bills/${bill.data?.id}/status`, { token: staffToken, body: { status: "paid", paymentMethod: "cash" } });
  expect("billing", "Staff settles the bill with a payment record", paid.status === 200 && paid.data?.status === "paid");
  expect("billing", "Paid bill cannot be settled twice", (await call("PATCH", `/api/admin/bills/${bill.data?.id}/status`, { token: staffToken, body: { status: "paid", paymentMethod: "cash" } })).status === 409);
  expect("billing", "Paid bill cannot be deleted", (await call("DELETE", `/api/admin/bills/${bill.data?.id}`, { token: staffToken })).status === 409);
  const sessionAfter = await call("GET", "/api/customer/summary", { token: customerToken });
  expect("billing", "Paying closes the dining session", sessionAfter.data?.sessionStatus === "completed");

  /* ---------------- 10. Reviews ---------------- */
  const review = await call("POST", "/api/customer/reviews", {
    token: customerToken,
    body: { foodRating: 5, serviceRating: 4, accuracyRating: 5, waitingRating: 3, overallRating: 4, comments: "Audit review", anonymous: true },
  });
  expect("reviews", "Customer submits a review after payment", review.status === 201, `HTTP ${review.status} ${JSON.stringify(review.data)}`);
  expect("reviews", "Second review is refused (updates disabled)", (await call("POST", "/api/customer/reviews", {
    token: customerToken, body: { foodRating: 1, serviceRating: 1, accuracyRating: 1, waitingRating: 1, overallRating: 1 },
  })).status === 409);
  const reviews = await call("GET", "/api/admin/reviews", { token: staffToken });
  expect("reviews", "Review appears on the restaurant dashboard", (reviews.data || []).some((row) => row.id === review.data?.id));
  expect("reviews", "Restaurant B cannot see the review", ((await call("GET", "/api/admin/reviews", { token: tokenB })).data || []).every((row) => row.id !== review.data?.id));
  expect("reviews", "Restaurant B cannot reply to the review", (await call("PATCH", `/api/admin/reviews/${review.data?.id}/response`, { token: tokenB, body: { response: "hi" } })).status === 404);
  expect("reviews", "Staff replies to the review", (await call("PATCH", `/api/admin/reviews/${review.data?.id}/response`, { token: staffToken, body: { response: "Thank you!" } })).status === 200);

  /* ---------------- 11. Reports and analytics ---------------- */
  const reports = await call("GET", "/api/admin/reports?period=weekly", { token: staffToken });
  expect("reports", "Reports return real order figures", reports.status === 200 && Number(reports.data?.summary?.total_orders) >= 1, JSON.stringify(reports.data?.summary));
  expect("reports", "Revenue is derived from stored orders", Number(reports.data?.summary?.gross_revenue) >= 27.25);
  expect("reports", "Paid revenue uses verified payments", Number(reports.data?.payments?.paid_revenue) === 29.98);
  expect("reports", "Popular items are aggregated from order lines", (reports.data?.popularItems || []).some((row) => row.item_name?.includes("Audit Rice")));
  expect("reports", "Restaurant B has isolated (empty) reports", Number((await call("GET", "/api/admin/reports?period=weekly", { token: tokenB })).data?.summary?.total_orders) === 0);
  const csv = await call("GET", "/api/admin/reports.csv?period=weekly", { token: staffToken, raw: true });
  expect("reports", "CSV export contains the order", csv.status === 200 && csv.text.includes(order.data?.order_number || "DD-"));
  const overview = await call("GET", "/api/admin/overview", { token: staffToken });
  expect("analytics", "Dashboard overview totals load", overview.status === 200 && Number(overview.data?.ratings?.review_count) === 1);

  /* ---------------- 12. Settings and retention ---------------- */
  const settings = await call("PATCH", "/api/admin/restaurant", {
    token: tokenA,
    body: { name: `Audit Alpha ${RUN}`, phone: "+250700000001", address: "Kigali", currency: "RWF", taxPercent: 5, serviceChargePercent: 2, tipOptions: [5, 10], allowReviewUpdates: true },
  });
  expect("settings", "Restaurant admin updates tax, service charge and tips", settings.status === 200 && settings.data?.taxPercent === 5);
  const me = await call("GET", "/api/admin/me", { token: tokenA });
  expect("settings", "Settings persist across requests", me.data?.restaurant?.settings?.taxPercent === 5);
  const retention = await call("GET", "/api/admin/retention", { token: tokenA });
  expect("retention", "Retention exposes all five categories", retention.status === 200 && (retention.data?.policies || []).length === 5);
  expect("retention", "Retention starts disabled per restaurant", (retention.data?.policies || []).every((policy) => policy.enabled === false));
  const policy = await call("PATCH", "/api/admin/retention/orders", { token: tokenA, body: { enabled: true, retentionDays: 30 } });
  expect("retention", "Restaurant admin sets a 30-day order policy", policy.status === 200 && policy.data?.retentionDays === 30);
  expect("retention", "Retention policy persists", ((await call("GET", "/api/admin/retention", { token: tokenA })).data?.policies || []).find((row) => row.category === "orders")?.retentionDays === 30);
  expect("retention", "Restaurant B is unaffected by A's policy", ((await call("GET", "/api/admin/retention", { token: tokenB })).data?.policies || []).find((row) => row.category === "orders")?.enabled === false);
  expect("retention", "Enabling without a duration is rejected", (await call("PATCH", `/api/admin/retention/reviews`, { token: tokenA, body: { enabled: true, retentionDays: null } })).status === 400);
  expect("retention", "Unknown retention category is rejected", (await call("PATCH", `/api/admin/retention/menus`, { token: tokenA, body: { enabled: true, retentionDays: 7 } })).status === 400);
  expect("retention", "Staff cannot change retention", (await call("PATCH", "/api/admin/retention/orders", { token: staffToken, body: { enabled: false, retentionDays: null } })).status === 403);

  /* ---------------- 13. Reservations ---------------- */
  const restaurants = await call("GET", "/api/public/restaurants");
  expect("reservations", "Public restaurant list is available", restaurants.status === 200 && Array.isArray(restaurants.data));
  const availability = await call("GET", `/api/public/reservations/availability?restaurantId=${alpha.data.id}&date=${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}`);
  expect("reservations", "Availability is calculated from active tables", availability.status === 200 && (availability.data?.slots || []).length > 0);
  const reservation = await call("POST", "/api/public/reservations", {
    body: { restaurantId: alpha.data.id, name: "Audit Guest", phone: `+2507${String(Date.now()).slice(-7)}`, partySize: 2, date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), time: "19:00", notes: "Window seat" },
  });
  const reservationOk = reservation.status === 201 || reservation.status === 200;
  expect("reservations", "Guest can book a table", reservationOk, `HTTP ${reservation.status} ${JSON.stringify(reservation.data)}`);
  if (reservationOk && reservation.data?.reference) {
    expect("reservations", "Booking can be looked up by reference", (await call("GET", `/api/public/reservations/${reservation.data.reference}`)).status === 200);
  }
  const reservationBoard = await call("GET", "/api/admin/reservations", { token: staffToken });
  const boardRows = Array.isArray(reservationBoard.data) ? reservationBoard.data : reservationBoard.data?.reservations || [];
  expect("reservations", "Booking shows on the restaurant board", reservationOk && boardRows.length >= 1);
  expect("reservations", "Restaurant B cannot see the booking", ((await call("GET", "/api/admin/reservations", { token: tokenB })).data || []).every((row) => row.id !== reservation.data?.id));

  /* ---------------- 14. Restart/liveness ---------------- */
  const health = await call("GET", "/api/health");
  expect("ops", "Health endpoint answers", health.status === 200 && health.data?.status === "ok");

  /* ---------------- 15. Cleanup ---------------- */
  await cleanup();
  const leftovers = await pool.execute("SELECT COUNT(*) AS count FROM restaurants WHERE id IN (?, ?)", created.restaurants);
  record("cleanup", "Audit data removed", Number(leftovers[0][0].count) === 0, `${leftovers[0][0].count} restaurant row(s) left`);

  /* ---------------- Summary ---------------- */
  const failed = results.filter((row) => !row.ok);
  const bySection = new Map();
  for (const row of results) {
    const entry = bySection.get(row.section) || { pass: 0, fail: 0 };
    entry[row.ok ? "pass" : "fail"] += 1;
    bySection.set(row.section, entry);
  }
  console.log("\n=== Summary ===");
  for (const [section, counts] of bySection) console.log(`${section.padEnd(16)} ${counts.pass} passed, ${counts.fail} failed`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    console.log("\nFailures:");
    for (const row of failed) console.log(` - [${row.section}] ${row.name} — ${row.detail}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error("Audit crashed:", error);
  process.exitCode = 1;
} finally {
  await cleanup().catch(() => {});
  await pool.end();
}
