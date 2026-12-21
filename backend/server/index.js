import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import { Server } from "socket.io";
import { z } from "zod";
import { inTransaction, pool } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const httpServer = http.createServer(app);
const production = process.env.NODE_ENV === "production";
// WEB_ORIGIN accepts a comma-separated list so a site and its API can live on
// different hosts (for example a Netlify frontend and a Node API host).
const webOrigins = (process.env.WEB_ORIGIN || process.env.FRONTEND_URL || "http://localhost:5180")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const webOrigin = webOrigins[0];
const jwtSecret = process.env.JWT_SECRET || (!production ? randomBytes(48).toString("base64url") : "");
const uploadDir = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, "..", "uploads"));

if (jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be set to a random value of at least 32 characters before starting in production. Without it every restart would sign users out. See docs/DEPLOYMENT.md for the one-line command that generates one.");
}
if (!process.env.JWT_SECRET) {
  console.warn("JWT_SECRET is unset; using an ephemeral development key. Sessions will reset when the API restarts.");
}
// Hosts mount persistent volumes as root, so the app user may not be allowed to
// create the uploads folder. Warn instead of crash-looping: sign-in and data keep
// working, only new image uploads fail.
try {
  fs.mkdirSync(uploadDir, { recursive: true });
} catch (error) {
  console.error(`Uploads folder "${uploadDir}" could not be created (${error.code}). Point UPLOAD_DIR at a writable path on the persistent volume.`);
}

const corsOptions = {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/+$/, "");
    return callback(null, webOrigins.includes(normalized));
  },
  methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
  credentials: true,
};

if (production && !process.env.WEB_ORIGIN && !process.env.FRONTEND_URL) {
  console.warn(`WEB_ORIGIN is unset; CORS only allows ${webOrigin}. Set WEB_ORIGIN (or FRONTEND_URL) to your deployed site origin (comma-separate several).`);
}

const io = new Server(httpServer, { cors: corsOptions });

app.disable("x-powered-by");
// Behind Render, Railway, Fly, Heroku, nginx or any other reverse proxy the
// client IP arrives in X-Forwarded-For. Without this, express-rate-limit warns
// on every request and all guests share one rate-limit bucket.
if (process.env.TRUST_PROXY !== undefined) {
  app.set("trust proxy", process.env.TRUST_PROXY === "true" ? 1 : Number(process.env.TRUST_PROXY) || 1);
} else if (production) {
  app.set("trust proxy", 1);
}
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: ["'self'", ...webOrigins, "ws:", "wss:"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", "data:", "https:"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    },
  },
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));
app.use(cors(corsOptions));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use("/uploads", express.static(uploadDir, { maxAge: production ? "7d" : 0, index: false }));

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const fail = (status, message) => Object.assign(new Error(message), { status });
const id = () => randomUUID();
const jsonValue = (value, fallback) => value == null ? fallback : typeof value === "string" ? JSON.parse(value) : value;
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_RATE_LIMIT) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  // Successful sign-ins never count, so a busy shift cannot lock staff out.
  skipSuccessfulRequests: true,
  handler: (_req, res) => res.status(429).json({ error: "Too many sign-in attempts from this network. Wait a few minutes and try again." }),
});
// Guests share the restaurant's wifi, so one IP can legitimately send a burst of
// orders, service requests and bill requests. Keep the window short and the
// ceiling generous enough for a full table room, not a single diner.
const customerActionLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.CUSTOMER_RATE_LIMIT) || 120,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: "That’s a lot of requests at once. Wait a moment and try again." }),
});
const retentionCategories = ["orders", "reports", "reviews", "billing", "service_requests"];
const retentionLabels = {
  orders: "Orders",
  reports: "Reports",
  reviews: "Reviews and ratings",
  billing: "Billing records",
  service_requests: "Service requests",
};
const retentionIntervalMs = 24 * 60 * 60 * 1000;

function signToken(payload, expiresIn = "12h") {
  return jwt.sign(payload, jwtSecret, { expiresIn, issuer: "dine-and-dash" });
}

function verifyToken(token) {
  return jwt.verify(token, jwtSecret, { issuer: "dine-and-dash" });
}

function bearerToken(req) {
  const value = req.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

const adminAuth = asyncRoute(async (req, _res, next) => {
  try {
    const token = bearerToken(req);
    if (!token) throw fail(401, "Please sign in to continue.");
    const claims = verifyToken(token);
    if (claims.type !== "restaurant" || !["restaurant_admin", "staff"].includes(claims.role)) {
      throw fail(403, "Restaurant administrator or staff access is required.");
    }
    const [users] = await pool.execute(
      `SELECT u.id, u.restaurant_id, u.role, u.active, r.active AS restaurant_active
       FROM users u JOIN restaurants r ON r.id = u.restaurant_id
       WHERE u.id = ? AND u.restaurant_id = ?`,
      [claims.userId, claims.restaurantId],
    );
    if (!users.length || !users[0].active || !users[0].restaurant_active || users[0].role !== claims.role) {
      throw fail(401, "Your account or restaurant workspace is inactive. Please contact the platform administrator.");
    }
    req.user = { ...claims, role: users[0].role };
    next();
  } catch (error) {
    next(error.name === "JsonWebTokenError" || error.name === "TokenExpiredError" ? fail(401, "Your session has expired. Please sign in again.") : error);
  }
});

const platformAuth = asyncRoute(async (req, _res, next) => {
  try {
    const token = bearerToken(req);
    if (!token) throw fail(401, "Please sign in to continue.");
    const claims = verifyToken(token);
    if (claims.type !== "platform" || claims.role !== "developer_admin") {
      throw fail(403, "Developer administrator access is required.");
    }
    const [users] = await pool.execute(
      "SELECT id, name, email, active FROM platform_users WHERE id = ?",
      [claims.userId],
    );
    if (!users.length || !users[0].active) throw fail(401, "The platform administrator account is inactive.");
    req.user = { ...claims, name: users[0].name, email: users[0].email, role: "developer_admin" };
    next();
  } catch (error) {
    next(error.name === "JsonWebTokenError" || error.name === "TokenExpiredError" ? fail(401, "Your session has expired. Please sign in again.") : error);
  }
});

const dashboardAuth = asyncRoute(async (req, res, next) => {
  try {
    const claims = verifyToken(bearerToken(req));
    if (claims.type === "platform") return platformAuth(req, res, next);
    return adminAuth(req, res, next);
  } catch (error) {
    next(error.name === "JsonWebTokenError" || error.name === "TokenExpiredError" ? fail(401, "Your session has expired. Please sign in again.") : error);
  }
});

function requireRole(...roles) {
  return (req, _res, next) => {
    const restaurantAdminHasOperationalAccess = roles.includes("staff") && req.user.role === "restaurant_admin";
    if (!roles.includes(req.user.role) && !restaurantAdminHasOperationalAccess) {
      return next(fail(403, "You do not have permission to perform this action."));
    }
    next();
  };
}

const customerAuth = asyncRoute(async (req, _res, next) => {
  try {
    const token = bearerToken(req);
    if (!token) throw fail(401, "Scan your table QR code to start a dining session.");
    const claims = verifyToken(token);
    if (claims.type !== "customer") throw fail(401, "This is not a customer session.");
    const [sessions] = await pool.execute(
      `SELECT s.id, s.restaurant_id, s.customer_id, s.table_id, s.status, t.table_number, r.name AS restaurant_name, r.currency
       FROM dining_sessions s
       JOIN restaurant_tables t ON t.id = s.table_id AND t.restaurant_id = s.restaurant_id
       JOIN restaurants r ON r.id = s.restaurant_id
       WHERE s.id = ? AND s.restaurant_id = ? AND s.table_id = ? AND r.active = TRUE
         AND (? IS NULL OR s.customer_id = ?)`,
      [claims.sessionId, claims.restaurantId, claims.tableId, claims.customerId || null, claims.customerId || null],
    );
    if (!sessions.length) throw fail(401, "This table session is no longer available. Scan the table QR code again.");
    req.customer = { ...claims, ...sessions[0] };
    next();
  } catch (error) {
    next(error.name === "JsonWebTokenError" || error.name === "TokenExpiredError" ? fail(401, "Your table session has expired. Scan the QR code again.") : error);
  }
});

function adminAudit(req, action, entityType, entityId, details = null, connection = pool) {
  return connection.execute(
    "INSERT INTO audit_logs (id, restaurant_id, user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [id(), req.user.restaurantId, req.user.userId, action, entityType, entityId, details ? JSON.stringify(details) : null],
  );
}

function emitRestaurant(restaurantId, event, payload) {
  io.to(`restaurant:${restaurantId}`).emit(event, payload);
}

function emitCustomer(sessionId, event, payload) {
  io.to(`session:${sessionId}`).emit(event, payload);
}

async function createRestaurantNotification(connection, restaurantId, eventType, relatedId, payload) {
  const notificationId = id();
  await connection.execute(
    `INSERT INTO notifications (id, restaurant_id, event_type, related_id, payload)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [notificationId, restaurantId, eventType, relatedId, JSON.stringify(payload)],
  );
  const [rows] = await connection.execute(
    `SELECT id, restaurant_id, event_type, related_id, payload,
            DATE_FORMAT(DATE_SUB(created_at, INTERVAL TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), CURRENT_TIMESTAMP) MINUTE),
              '%Y-%m-%dT%H:%i:%s.000Z') AS created_at
     FROM notifications WHERE restaurant_id = ? AND event_type = ? AND related_id = ?`,
    [restaurantId, eventType, relatedId],
  );
  const row = rows[0];
  return {
    created: row.id === notificationId,
    record: { ...row, payload: jsonValue(row.payload, {}) },
  };
}

function nextRetentionRunAt(lastRun) {
  const lastRunAt = lastRun?.finished_at || lastRun?.started_at;
  const lastRunTime = lastRunAt ? new Date(lastRunAt).getTime() : Date.now();
  return new Date(lastRunTime + retentionIntervalMs).toISOString();
}

function estimateNextDeletionAt(eligibleRecords, nextExpirationAt, nextScheduledAt) {
  if (!eligibleRecords && !nextExpirationAt) return null;
  const nextCheck = Math.max(Date.now(), new Date(nextScheduledAt).getTime());
  if (eligibleRecords) return new Date(nextCheck).toISOString();
  const expiry = new Date(nextExpirationAt).getTime();
  const checksAfterFirst = Math.max(0, Math.ceil((expiry - nextCheck) / retentionIntervalMs));
  return new Date(nextCheck + checksAfterFirst * retentionIntervalMs).toISOString();
}

async function retentionPreview(restaurantId, category, retentionDays, nextScheduledAt) {
  if (!retentionDays || category === "reports") {
    return { eligibleRecords: 0, approachingExpiration: 0, nextDeletionAt: null };
  }
  const now = new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 86400000);
  const approachingStart = new Date(now.getTime() + (7 - retentionDays) * 86400000);
  const source = {
    orders: {
      table: "orders",
      date: "created_at",
      filter: ` AND NOT EXISTS (
        SELECT 1 FROM bill_requests b
        WHERE b.restaurant_id = orders.restaurant_id
          AND b.dining_session_id = orders.dining_session_id
          AND b.status IN ('requested','issued','unpaid')
      )`,
    },
    reviews: { table: "reviews", date: "created_at", filter: "" },
    billing: { table: "bill_requests", date: "requested_at", filter: " AND status IN ('paid','unpaid')" },
    service_requests: { table: "service_requests", date: "created_at", filter: "" },
  }[category];
  const [rows] = await pool.execute(
    `SELECT
       COALESCE(SUM(${source.date} < ?), 0) AS eligible_records,
       COALESCE(SUM(${source.date} >= ? AND ${source.date} < ? AND ${source.date} <= UTC_TIMESTAMP()), 0) AS approaching_expiration,
       MIN(CASE WHEN ${source.date} >= ? AND ${source.date} <= UTC_TIMESTAMP()
         THEN DATE_ADD(${source.date}, INTERVAL ? DAY) END) AS next_deletion_at
     FROM ${source.table}
     WHERE restaurant_id = ?${source.filter}`,
    [cutoff, cutoff, approachingStart, cutoff, retentionDays, restaurantId],
  );
  const eligibleRecords = Number(rows[0].eligible_records);
  return {
    eligibleRecords,
    approachingExpiration: Number(rows[0].approaching_expiration),
    nextDeletionAt: estimateNextDeletionAt(eligibleRecords, rows[0].next_deletion_at, nextScheduledAt),
  };
}

async function logRetentionFailure(policy, error) {
  await pool.execute(
    `INSERT INTO retention_history
      (id, restaurant_id, category, retention_days, status, details)
     VALUES (?, ?, ?, ?, 'failed', ?)`,
    [id(), policy.restaurant_id, policy.category, policy.retention_days, String(error.message || error).slice(0, 1000)],
  );
}

async function processRetentionPolicy(policy) {
  const { restaurant_id: restaurantId, category, retention_days: retentionDays } = policy;
  if (category === "reports") {
    await pool.execute(
      `INSERT INTO retention_history
        (id, restaurant_id, category, retention_days, status, details)
       VALUES (?, ?, 'reports', ?, 'skipped', ?)`,
      [id(), restaurantId, retentionDays, "Reports are generated on demand and are not stored as report files."],
    );
    return;
  }

  const table = {
    orders: "orders",
    reviews: "reviews",
    service_requests: "service_requests",
  }[category];
  if (table) {
    // An order that still backs an open bill is live bookkeeping, not history:
    // deleting it would silently shrink a bill the guest is about to pay.
    const openBillGuard = table === "orders"
      ? ` AND NOT EXISTS (
            SELECT 1 FROM bill_requests b
            WHERE b.restaurant_id = ${table}.restaurant_id
              AND b.dining_session_id = ${table}.dining_session_id
              AND b.status IN ('requested','issued','unpaid')
          )`
      : "";
    let totalDeleted = 0;
    while (true) {
      const deletedCount = await inTransaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT id FROM ${table}
           WHERE restaurant_id = ? AND created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)${openBillGuard}
           ORDER BY created_at LIMIT 500 FOR UPDATE`,
          [restaurantId, retentionDays],
        );
        if (!rows.length) return 0;
        const placeholders = rows.map(() => "?").join(",");
        const [result] = await connection.execute(
          `DELETE FROM ${table} WHERE restaurant_id = ? AND id IN (${placeholders})`,
          [restaurantId, ...rows.map((row) => row.id)],
        );
        await connection.execute(
          `INSERT INTO retention_history
            (id, restaurant_id, category, retention_days, status, records_deleted)
           VALUES (?, ?, ?, ?, 'success', ?)`,
          [id(), restaurantId, category, retentionDays, result.affectedRows],
        );
        return result.affectedRows;
      });
      totalDeleted += deletedCount;
      if (deletedCount < 500) break;
    }
    if (!totalDeleted) {
      await pool.execute(
        `INSERT INTO retention_history
          (id, restaurant_id, category, retention_days, status, records_deleted, details)
         VALUES (?, ?, ?, ?, 'success', 0, ?)`,
        [id(), restaurantId, category, retentionDays, `No ${retentionLabels[category].toLowerCase()} older than ${retentionDays} day(s) needed removal.`],
      );
    }
    return;
  }

  if (category !== "billing") throw new Error(`Unsupported retention category: ${category}`);
  let totalArchived = 0;
  while (true) {
    const archivedCount = await inTransaction(async (connection) => {
      const [bills] = await connection.execute(
        `SELECT id, restaurant_id, dining_session_id, status, subtotal, tax_amount, service_charge,
                tip_amount, total, requested_at, updated_at
         FROM bill_requests
         WHERE restaurant_id = ? AND requested_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)
           AND status IN ('paid','unpaid')
         ORDER BY requested_at LIMIT 50 FOR UPDATE`,
        [restaurantId, retentionDays],
      );
      if (!bills.length) return 0;

      const billIds = bills.map((bill) => bill.id);
      const billPlaceholders = billIds.map(() => "?").join(",");
      const [payments] = await connection.execute(
        `SELECT id, bill_request_id, amount, payment_method, transaction_reference, status,
                verified_by, created_at, verified_at
         FROM payments WHERE restaurant_id = ? AND bill_request_id IN (${billPlaceholders})
         ORDER BY created_at`,
        [restaurantId, ...billIds],
      );
      const sessionIds = [...new Set(bills.map((bill) => bill.dining_session_id))];
      const sessionPlaceholders = sessionIds.map(() => "?").join(",");
      const [orders] = await connection.execute(
        `SELECT id, dining_session_id, order_number, status, subtotal, tax_amount, service_charge,
                total, created_at, deleted_at
         FROM orders WHERE restaurant_id = ? AND dining_session_id IN (${sessionPlaceholders})
         ORDER BY created_at`,
        [restaurantId, ...sessionIds],
      );
      let items = [];
      if (orders.length) {
        const orderIds = orders.map((order) => order.id);
        const [orderItems] = await connection.execute(
          `SELECT id, order_id, item_name, quantity, unit_price, customization, special_instructions
           FROM order_items WHERE restaurant_id = ? AND order_id IN (${orderIds.map(() => "?").join(",")})`,
          [restaurantId, ...orderIds],
        );
        items = orderItems;
      }
      const archiveRows = bills.map((bill) => [
        id(),
        restaurantId,
        bill.id,
        retentionDays,
        JSON.stringify(bill),
        JSON.stringify(payments.filter((payment) => payment.bill_request_id === bill.id)),
        JSON.stringify(orders
          .filter((order) => order.dining_session_id === bill.dining_session_id)
          .map((order) => ({
            ...order,
            items: items.filter((item) => item.order_id === order.id),
          }))),
      ]);
      await connection.query(
        `INSERT INTO billing_retention_archive
          (id, restaurant_id, source_bill_id, retention_days, bill_snapshot, payments_snapshot, orders_snapshot)
         VALUES ?`,
        [archiveRows],
      );
      const [deleted] = await connection.execute(
        `DELETE FROM bill_requests WHERE restaurant_id = ? AND id IN (${billPlaceholders})
           AND requested_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)
           AND status IN ('paid','unpaid')`,
        [restaurantId, ...billIds, retentionDays],
      );
      await connection.execute(
        `INSERT INTO retention_history
          (id, restaurant_id, category, retention_days, status, records_deleted, records_archived, details)
         VALUES (?, ?, 'billing', ?, 'success', ?, ?, ?)`,
        [id(), restaurantId, retentionDays, deleted.affectedRows, archiveRows.length,
          "Bill and payment evidence archived before active billing records were removed."],
      );
      return deleted.affectedRows;
    });
    totalArchived += archivedCount;
    if (archivedCount < 50) break;
  }
  if (!totalArchived) {
    await pool.execute(
      `INSERT INTO retention_history
        (id, restaurant_id, category, retention_days, status, records_deleted, records_archived, details)
       VALUES (?, ?, 'billing', ?, 'success', 0, 0, ?)`,
      [id(), restaurantId, retentionDays, `No paid or finalized bills older than ${retentionDays} day(s) needed archiving.`],
    );
  }
}

async function runRetentionCleanup() {
  const connection = await pool.getConnection();
  let locked = false;
  let runId;
  try {
    const [[lock]] = await connection.query("SELECT GET_LOCK('e_meza_retention_worker', 0) AS acquired");
    if (Number(lock.acquired) !== 1) return;
    locked = true;
    // A run that never finished means the process died mid-cleanup. Report it as
    // interrupted instead of leaving a perpetual "running" row on the dashboard.
    await connection.execute(
      `UPDATE retention_job_runs
       SET status = 'failed', error_message = COALESCE(error_message, 'Interrupted before completion'),
           finished_at = UTC_TIMESTAMP()
       WHERE status = 'running' AND started_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR)`,
    );
    runId = id();
    await connection.execute(
      "INSERT INTO retention_job_runs (id, status, started_at) VALUES (?, 'running', UTC_TIMESTAMP())",
      [runId],
    );
    const [policies] = await connection.execute(
      `SELECT p.restaurant_id, p.category, p.retention_days
       FROM retention_policies p
       WHERE p.enabled = TRUE AND p.retention_days IS NOT NULL
      ORDER BY p.restaurant_id,
        FIELD(p.category, 'billing', 'orders', 'reviews', 'service_requests', 'reports')`,
    );
    const failures = [];
    for (const policy of policies) {
      try {
        await processRetentionPolicy(policy);
      } catch (error) {
        failures.push(`${policy.restaurant_id}/${policy.category}: ${String(error.message || error).slice(0, 300)}`);
        try {
          await logRetentionFailure(policy, error);
        } catch (logError) {
          failures.push(`Could not save failure history: ${String(logError.message || logError).slice(0, 300)}`);
        }
      }
    }
    const status = failures.length ? "failed" : "success";
    await connection.execute(
      `UPDATE retention_job_runs
       SET status = ?, categories_processed = ?, error_message = ?, finished_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [status, policies.length, failures.length ? failures.join("; ").slice(0, 1000) : null, runId],
    );
    if (failures.length) console.error("Retention cleanup completed with errors:", failures);
  } catch (error) {
    console.error("Retention cleanup failed:", error);
    if (runId) {
      await connection.execute(
        `UPDATE retention_job_runs
         SET status = 'failed', error_message = ?, finished_at = UTC_TIMESTAMP()
         WHERE id = ?`,
        [String(error.message || error).slice(0, 1000), runId],
      );
    }
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK('e_meza_retention_worker')");
    connection.release();
  }
}

io.use(async (socket, next) => {
  try {
    const claims = verifyToken(socket.handshake.auth?.token || "");
    if (claims.type === "restaurant" && ["restaurant_admin", "staff"].includes(claims.role)) {
      const [users] = await pool.execute(
        `SELECT u.id, u.restaurant_id, u.role, u.active, r.active AS restaurant_active
         FROM users u JOIN restaurants r ON r.id = u.restaurant_id
         WHERE u.id = ? AND u.restaurant_id = ?`,
        [claims.userId, claims.restaurantId],
      );
      if (!users.length || !users[0].active || !users[0].restaurant_active || users[0].role !== claims.role) throw new Error("Inactive account");
      socket.data = { type: "restaurant", role: users[0].role, restaurantId: claims.restaurantId, userId: claims.userId };
      return next();
    }
    if (claims.type === "customer" && claims.sessionId) {
      const [sessions] = await pool.execute(
        `SELECT s.id FROM dining_sessions s JOIN restaurants r ON r.id = s.restaurant_id
         WHERE s.id = ? AND s.restaurant_id = ? AND s.table_id = ? AND r.active = TRUE
           AND (? IS NULL OR s.customer_id = ?)`,
        [claims.sessionId, claims.restaurantId, claims.tableId, claims.customerId || null, claims.customerId || null],
      );
      if (!sessions.length) throw new Error("Session no longer exists");
      socket.data = { type: "customer", sessionId: claims.sessionId, restaurantId: claims.restaurantId };
      return next();
    }
    next(new Error("Not authorized"));
  } catch (error) {
    if (error.name !== "JsonWebTokenError" && error.name !== "TokenExpiredError") console.error("Socket authentication failed:", error);
    next(new Error("Not authorized"));
  }
});

io.on("connection", (socket) => {
  if (socket.data.type === "restaurant") socket.join(`restaurant:${socket.data.restaurantId}`);
  if (socket.data.type === "customer") socket.join(`session:${socket.data.sessionId}`);
});

app.post("/api/auth/register", loginLimiter, (_req, _res, next) => {
  next(fail(403, "Restaurant accounts are created by the Developer Admin. Please contact your platform administrator."));
});

app.post("/api/auth/login", loginLimiter, asyncRoute(async (req, res) => {
  const input = z.object({ email: z.string().trim().email().max(190), password: z.string().min(1).max(100) }).parse(req.body);
  const email = input.email.toLowerCase();
  const [platformUsers] = await pool.execute(
    "SELECT id, name, email, password_hash, active FROM platform_users WHERE LOWER(email) = ?",
    [email],
  );
  const platformUser = platformUsers[0];
  if (platformUser) {
    if (platformUser.active && await bcrypt.compare(input.password, platformUser.password_hash)) {
      const token = signToken({ type: "platform", userId: platformUser.id, role: "developer_admin", name: platformUser.name });
      return res.json({
        token,
        user: { id: platformUser.id, name: platformUser.name, email: platformUser.email, role: "developer_admin" },
      });
    }
    throw fail(401, "Email or password is incorrect.");
  }
  const [users] = await pool.execute(
    `SELECT u.id, u.restaurant_id, u.name, u.email, u.password_hash, u.role, u.active,
            r.name AS restaurant_name, r.slug, r.currency, r.active AS restaurant_active
     FROM users u JOIN restaurants r ON r.id = u.restaurant_id WHERE LOWER(u.email) = ?`,
    [email],
  );
  const user = users[0];
  if (!user || !user.active || !user.restaurant_active || !(await bcrypt.compare(input.password, user.password_hash))) {
    throw fail(401, "Email or password is incorrect.");
  }
  const token = signToken({ type: "restaurant", userId: user.id, restaurantId: user.restaurant_id, role: user.role, name: user.name });
  res.json({
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
    restaurant: { id: user.restaurant_id, name: user.restaurant_name, slug: user.slug, currency: user.currency },
  });
}));

app.get("/api/public/qr/:qrId", asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT t.id AS table_id, t.table_number, t.qr_id, r.id AS restaurant_id, r.name AS restaurant_name, r.slug, r.currency
     FROM restaurant_tables t JOIN restaurants r ON r.id = t.restaurant_id
     WHERE t.qr_id = ? AND t.active = TRUE AND r.active = TRUE`,
    [req.params.qrId],
  );
  if (!rows.length) throw fail(404, "This table QR code is no longer active. Please ask staff for help.");
  res.json(rows[0]);
}));

app.post("/api/public/session", customerActionLimiter, asyncRoute(async (req, res) => {
  const { qrId } = z.object({ qrId: z.string().uuid() }).parse(req.body);
  const session = await inTransaction(async (connection) => {
    const [tables] = await connection.execute(
      `SELECT t.id AS table_id, t.table_number, t.restaurant_id, r.name AS restaurant_name, r.slug, r.currency
       FROM restaurant_tables t JOIN restaurants r ON r.id = t.restaurant_id
       WHERE t.qr_id = ? AND t.active = TRUE FOR UPDATE`,
      [qrId],
    );
    if (!tables.length) throw fail(404, "This table QR code is no longer active. Please ask staff for help.");
    const table = tables[0];
    const [open] = await connection.execute(
      "SELECT id, customer_id, session_identifier FROM dining_sessions WHERE restaurant_id = ? AND table_id = ? AND status = 'open' ORDER BY started_at DESC LIMIT 1 FOR UPDATE",
      [table.restaurant_id, table.table_id],
    );
    if (open.length) return { ...table, sessionId: open[0].id, sessionIdentifier: open[0].session_identifier };
    const sessionId = id();
    const customerId = id();
    const sessionIdentifier = id();
    await connection.execute("INSERT INTO customers (id, restaurant_id) VALUES (?, ?)", [customerId, table.restaurant_id]);
    await connection.execute(
      "INSERT INTO dining_sessions (id, restaurant_id, customer_id, table_id, session_identifier, status) VALUES (?, ?, ?, ?, ?, 'open')",
      [sessionId, table.restaurant_id, customerId, table.table_id, sessionIdentifier],
    );
    return { ...table, sessionId, customerId, sessionIdentifier };
  });
  const token = signToken({
    type: "customer",
    sessionId: session.sessionId,
    customerId: session.customer_id ?? session.customerId,
    restaurantId: session.restaurant_id,
    tableId: session.table_id,
    sessionIdentifier: session.sessionIdentifier,
  });
  res.status(201).json({
    token,
    session: { id: session.sessionId, customerId: session.customer_id ?? session.customerId, tableNumber: session.table_number, status: "open" },
    restaurant: { id: session.restaurant_id, name: session.restaurant_name, slug: session.slug, currency: session.currency },
  });
}));

app.get("/api/customer/menu", customerAuth, asyncRoute(async (req, res) => {
  const [categories] = await pool.execute(
    "SELECT id, name, description, sort_order FROM menu_categories WHERE restaurant_id = ? ORDER BY sort_order, name",
    [req.customer.restaurant_id],
  );
  const [items] = await pool.execute(
    `SELECT id, category_id, name, description, price, image_url, availability, customization_options
     FROM menu_items WHERE restaurant_id = ? ORDER BY name`,
    [req.customer.restaurant_id],
  );
  const [settingsRows] = await pool.execute(
    "SELECT settings FROM restaurants WHERE id = ?",
    [req.customer.restaurant_id],
  );
  res.set("Cache-Control", "private, max-age=60");
  res.json({
    restaurant: {
      id: req.customer.restaurant_id,
      name: req.customer.restaurant_name,
      currency: req.customer.currency,
      settings: jsonValue(settingsRows[0]?.settings, {}),
    },
    tableNumber: req.customer.table_number,
    categories,
    items: items.map((item) => ({ ...item, customization_options: jsonValue(item.customization_options, []) })),
  });
}));

app.get("/api/customer/orders", customerAuth, asyncRoute(async (req, res) => {
  const [orders] = await pool.execute(
    `SELECT id, order_number, status, payment_status, subtotal, tax_amount, service_charge, total, created_at
     FROM orders WHERE restaurant_id = ? AND dining_session_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`,
    [req.customer.restaurant_id, req.customer.id],
  );
  if (!orders.length) return res.json([]);
  const orderIds = orders.map((order) => order.id);
  const [items] = await pool.query(
    `SELECT order_id, item_name, quantity, unit_price, customization, special_instructions
     FROM order_items WHERE restaurant_id = ? AND order_id IN (${orderIds.map(() => "?").join(",")}) ORDER BY item_name`,
    [req.customer.restaurant_id, ...orderIds],
  );
  res.json(orders.map((order) => ({ ...order, items: items.filter((item) => item.order_id === order.id) })));
}));

app.post("/api/customer/orders", customerActionLimiter, customerAuth, asyncRoute(async (req, res) => {
  const input = z.object({
    idempotencyKey: z.string().uuid(),
    items: z.array(z.object({
      menuItemId: z.string().uuid(),
      quantity: z.number().int().min(1).max(50),
      customization: z.string().trim().max(300).optional().default(""),
      specialInstructions: z.string().trim().max(500).optional().default(""),
    })).min(1),
  }).parse(req.body);

  const result = await inTransaction(async (connection) => {
    const [sessions] = await connection.execute(
      "SELECT id, restaurant_id, table_id, status FROM dining_sessions WHERE id = ? AND restaurant_id = ? AND table_id = ? FOR UPDATE",
      [req.customer.id, req.customer.restaurant_id, req.customer.table_id],
    );
    if (!sessions.length || sessions[0].status !== "open") throw fail(409, "This dining session is complete. Scan the table QR code to begin a new visit.");
    const [existing] = await connection.execute(
      "SELECT id, order_number, status, payment_status, total, created_at FROM orders WHERE restaurant_id = ? AND dining_session_id = ? AND idempotency_key = ?",
      [req.customer.restaurant_id, req.customer.id, input.idempotencyKey],
    );
    if (existing.length) return { order: existing[0], duplicate: true };
    const [bills] = await connection.execute(
      "SELECT id FROM bill_requests WHERE restaurant_id = ? AND dining_session_id = ?",
      [req.customer.restaurant_id, req.customer.id],
    );
    if (bills.length) throw fail(409, "A bill has already been requested for this visit. Ask staff if you need to add another item.");
    const itemIds = [...new Set(input.items.map((item) => item.menuItemId))];
    const [menuItems] = await connection.query(
      `SELECT id, name, price, availability FROM menu_items
       WHERE restaurant_id = ? AND id IN (${itemIds.map(() => "?").join(",")}) FOR UPDATE`,
      [req.customer.restaurant_id, ...itemIds],
    );
    const menuById = new Map(menuItems.map((item) => [item.id, item]));
    for (const item of input.items) {
      const current = menuById.get(item.menuItemId);
      if (!current) throw fail(400, "One of the selected menu items is no longer available.");
      if (current.availability !== "available") throw fail(409, `${current.name} is currently ${current.availability === "sold_out" ? "sold out" : "unavailable"}. Refresh the menu and update your order.`);
    }

    const [restaurants] = await connection.execute("SELECT settings, currency FROM restaurants WHERE id = ?", [req.customer.restaurant_id]);
    const settings = jsonValue(restaurants[0].settings, {});
    const subtotalCents = input.items.reduce((sum, item) => {
      const cents = Math.round(Number(menuById.get(item.menuItemId).price) * 100);
      return sum + cents * item.quantity;
    }, 0);
    const taxPercent = Math.max(0, Math.min(100, Number(settings.taxPercent) || 0));
    const servicePercent = Math.max(0, Math.min(100, Number(settings.serviceChargePercent) || 0));
    const taxCents = Math.round(subtotalCents * taxPercent / 100);
    const serviceCents = Math.round(subtotalCents * servicePercent / 100);
    const orderId = id();
    const orderNumber = `DD-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
    await connection.execute(
      `INSERT INTO orders (id, restaurant_id, table_id, dining_session_id, order_number, idempotency_key, status, subtotal, tax_amount, service_charge, total)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      [orderId, req.customer.restaurant_id, req.customer.table_id, req.customer.id, orderNumber, input.idempotencyKey,
        (subtotalCents / 100).toFixed(2), (taxCents / 100).toFixed(2), (serviceCents / 100).toFixed(2), ((subtotalCents + taxCents + serviceCents) / 100).toFixed(2)],
    );
    await connection.execute(
      "INSERT INTO order_status_history (id, restaurant_id, order_id, old_status, new_status) VALUES (?, ?, ?, NULL, 'pending')",
      [id(), req.customer.restaurant_id, orderId],
    );
    for (const item of input.items) {
      const menuItem = menuById.get(item.menuItemId);
      await connection.execute(
        `INSERT INTO order_items (id, restaurant_id, order_id, menu_item_id, item_name, quantity, unit_price, customization, special_instructions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id(), req.customer.restaurant_id, orderId, menuItem.id, menuItem.name, item.quantity, menuItem.price, item.customization || null, item.specialInstructions || null],
      );
    }
    const [created] = await connection.execute(
      "SELECT id, order_number, status, payment_status, subtotal, tax_amount, service_charge, total, created_at FROM orders WHERE id = ?",
      [orderId],
    );
    const [createdItems] = await connection.execute(
      `SELECT item_name, quantity, unit_price, customization, special_instructions FROM order_items WHERE restaurant_id = ? AND order_id = ?`,
      [req.customer.restaurant_id, orderId],
    );
    const notification = await createRestaurantNotification(
      connection,
      req.customer.restaurant_id,
      "order",
      orderId,
      {
        orderNumber,
        tableNumber: req.customer.table_number,
        items: createdItems.map(({ item_name, quantity }) => ({ name: item_name, quantity })),
        total: created[0].total,
        currency: restaurants[0].currency,
        createdAt: created[0].created_at,
      },
    );
    return {
      order: { ...created[0], items: createdItems },
      duplicate: false,
      notification: notification.created ? notification.record : null,
    };
  });

  if (!result.duplicate) {
    emitRestaurant(req.customer.restaurant_id, "order:new", { order: result.order, tableNumber: req.customer.table_number });
    if (result.notification) emitRestaurant(req.customer.restaurant_id, "notification:new", result.notification);
    emitCustomer(req.customer.id, "order:update", result.order);
  }
  res.status(result.duplicate ? 200 : 201).json(result.order);
}));

app.post("/api/customer/service-requests", customerActionLimiter, customerAuth, asyncRoute(async (req, res) => {
  const input = z.object({
    requestType: z.enum(["waiter", "water", "cutlery", "napkins", "cleaning", "assistance", "other"]),
    description: z.string().trim().max(300).optional().default(""),
  }).parse(req.body);
  if (req.customer.status !== "open") throw fail(409, "This dining session is complete.");
  const result = await inTransaction(async (connection) => {
    const requestId = id();
    await connection.execute(
      `INSERT INTO service_requests (id, restaurant_id, dining_session_id, table_id, request_type, description)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [requestId, req.customer.restaurant_id, req.customer.id, req.customer.table_id, input.requestType, input.description || null],
    );
    const [rows] = await connection.execute("SELECT * FROM service_requests WHERE id = ?", [requestId]);
    const request = rows[0];
    const notification = await createRestaurantNotification(
      connection,
      req.customer.restaurant_id,
      "service_request",
      requestId,
      {
        requestType: request.request_type,
        tableNumber: req.customer.table_number,
        description: request.description,
        createdAt: request.created_at,
      },
    );
    return { request, notification: notification.created ? notification.record : null };
  });
  emitRestaurant(req.customer.restaurant_id, "service:new", { request: result.request, tableNumber: req.customer.table_number });
  if (result.notification) emitRestaurant(req.customer.restaurant_id, "notification:new", result.notification);
  res.status(201).json(result.request);
}));

app.get("/api/customer/bill", customerAuth, asyncRoute(async (req, res) => {
  const [bills] = await pool.execute(
    "SELECT id, status, subtotal, tax_amount, service_charge, tip_amount, total, requested_at, updated_at FROM bill_requests WHERE restaurant_id = ? AND dining_session_id = ?",
    [req.customer.restaurant_id, req.customer.id],
  );
  if (!bills.length) return res.json(null);
  const [orders] = await pool.execute(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.subtotal, o.tax_amount, o.service_charge, o.total, o.created_at
     FROM orders o WHERE o.restaurant_id = ? AND o.dining_session_id = ? AND o.status <> 'cancelled' AND o.deleted_at IS NULL ORDER BY o.created_at`,
    [req.customer.restaurant_id, req.customer.id],
  );
  const orderIds = orders.map((order) => order.id);
  let items = [];
  if (orderIds.length) {
    [items] = await pool.query(
      `SELECT order_id, item_name, quantity, unit_price, customization, special_instructions
       FROM order_items WHERE restaurant_id = ? AND order_id IN (${orderIds.map(() => "?").join(",")}) ORDER BY item_name`,
      [req.customer.restaurant_id, ...orderIds],
    );
  }
  res.json({ ...bills[0], orders: orders.map((order) => ({ ...order, items: items.filter((item) => item.order_id === order.id) })) });
}));

app.post("/api/customer/bill", customerActionLimiter, customerAuth, asyncRoute(async (req, res) => {
  const { tipPercent } = z.object({ tipPercent: z.number().min(0).max(100).default(0) }).parse(req.body || {});
  const result = await inTransaction(async (connection) => {
    const [sessions] = await connection.execute(
      "SELECT id, restaurant_id, status FROM dining_sessions WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.customer.id, req.customer.restaurant_id],
    );
    if (!sessions.length || sessions[0].status !== "open") throw fail(409, "This dining session is complete.");
    const [existing] = await connection.execute(
      "SELECT * FROM bill_requests WHERE restaurant_id = ? AND dining_session_id = ?",
      [req.customer.restaurant_id, req.customer.id],
    );
    if (existing.length) return { bill: existing[0], duplicate: true };
    const [lines] = await connection.execute(
      `SELECT COALESCE(SUM(subtotal), 0) AS subtotal, COALESCE(SUM(tax_amount), 0) AS tax_amount,
              COALESCE(SUM(service_charge), 0) AS service_charge
       FROM orders WHERE restaurant_id = ? AND dining_session_id = ? AND status <> 'cancelled'`,
      [req.customer.restaurant_id, req.customer.id],
    );
    const [sessionOrders] = await connection.execute(
      `SELECT order_number FROM orders
       WHERE restaurant_id = ? AND dining_session_id = ? AND status <> 'cancelled' AND deleted_at IS NULL
       ORDER BY created_at`,
      [req.customer.restaurant_id, req.customer.id],
    );
    const [restaurantRows] = await connection.execute("SELECT settings FROM restaurants WHERE id = ?", [req.customer.restaurant_id]);
    const settings = restaurantRows[0]?.settings || {};
    const allowedTips = Array.isArray(settings.tipOptions) ? settings.tipOptions.map(Number) : [5, 10, 15];
    if (tipPercent !== 0 && !allowedTips.includes(tipPercent)) throw fail(400, "Choose one of this restaurant’s suggested tip amounts.");
    const totals = lines[0];
    const subtotalCents = Math.round(Number(totals.subtotal) * 100);
    const taxCents = Math.round(Number(totals.tax_amount) * 100);
    const serviceCents = Math.round(Number(totals.service_charge) * 100);
    const tipCents = Math.round(subtotalCents * tipPercent / 100);
    const totalCents = subtotalCents + taxCents + serviceCents + tipCents;
    if (totalCents === 0) throw fail(409, "Place an order before requesting your bill.");
    const billId = id();
    await connection.execute(
      `INSERT INTO bill_requests (id, restaurant_id, dining_session_id, status, subtotal, tax_amount, service_charge, tip_amount, total)
       VALUES (?, ?, ?, 'requested', ?, ?, ?, ?, ?)`,
      [billId, req.customer.restaurant_id, req.customer.id, (subtotalCents / 100).toFixed(2),
        (taxCents / 100).toFixed(2), (serviceCents / 100).toFixed(2), (tipCents / 100).toFixed(2), (totalCents / 100).toFixed(2)],
    );
    const [created] = await connection.execute("SELECT * FROM bill_requests WHERE id = ?", [billId]);
    const [restaurants] = await connection.execute("SELECT currency FROM restaurants WHERE id = ?", [req.customer.restaurant_id]);
    const notification = await createRestaurantNotification(
      connection,
      req.customer.restaurant_id,
      "bill",
      billId,
      {
        tableNumber: req.customer.table_number,
        orderNumbers: sessionOrders.map((order) => order.order_number),
        total: created[0].total,
        currency: restaurants[0].currency,
        createdAt: created[0].requested_at,
      },
    );
    return { bill: created[0], duplicate: false, notification: notification.created ? notification.record : null };
  });
  if (!result.duplicate) {
    emitRestaurant(req.customer.restaurant_id, "bill:new", { bill: result.bill, tableNumber: req.customer.table_number });
    if (result.notification) emitRestaurant(req.customer.restaurant_id, "notification:new", result.notification);
  }
  res.status(result.duplicate ? 200 : 201).json(result.bill);
}));

app.post("/api/customer/reviews", customerActionLimiter, customerAuth, asyncRoute(async (req, res) => {
  const input = z.object({
    foodRating: z.number().int().min(1).max(5),
    serviceRating: z.number().int().min(1).max(5),
    accuracyRating: z.number().int().min(1).max(5),
    waitingRating: z.number().int().min(1).max(5),
    overallRating: z.number().int().min(1).max(5),
    comments: z.string().trim().max(2000).optional().default(""),
    anonymous: z.boolean().default(true),
    customerName: z.string().trim().max(120).optional().default(""),
  }).parse(req.body);
  const [sessions] = await pool.execute(
    "SELECT status FROM dining_sessions WHERE id = ? AND restaurant_id = ?",
    [req.customer.id, req.customer.restaurant_id],
  );
  if (sessions[0]?.status !== "completed") throw fail(409, "You can leave a review after your bill has been paid.");
  const [settingsRows] = await pool.execute("SELECT settings FROM restaurants WHERE id = ?", [req.customer.restaurant_id]);
  const settings = jsonValue(settingsRows[0]?.settings, {});
  const [existing] = await pool.execute(
    "SELECT id FROM reviews WHERE restaurant_id = ? AND dining_session_id = ?",
    [req.customer.restaurant_id, req.customer.id],
  );
  if (existing.length && !settings.allowReviewUpdates) throw fail(409, "A review has already been submitted for this visit.");
  if (existing.length) {
    await pool.execute(
      `UPDATE reviews SET food_rating = ?, service_rating = ?, accuracy_rating = ?, waiting_rating = ?,
       overall_rating = ?, comments = ?, customer_name = ?, anonymous = ? WHERE id = ? AND restaurant_id = ?`,
      [input.foodRating, input.serviceRating, input.accuracyRating, input.waitingRating, input.overallRating,
        input.comments || null, input.anonymous ? null : input.customerName || null, input.anonymous,
        existing[0].id, req.customer.restaurant_id],
    );
    res.json({ id: existing[0].id, updated: true });
    return;
  }
  const reviewId = id();
  await pool.execute(
    `INSERT INTO reviews (id, restaurant_id, dining_session_id, food_rating, service_rating, accuracy_rating, waiting_rating, overall_rating, comments, customer_name, anonymous)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [reviewId, req.customer.restaurant_id, req.customer.id, input.foodRating, input.serviceRating,
      input.accuracyRating, input.waitingRating, input.overallRating, input.comments || null,
      input.anonymous ? null : input.customerName || null, input.anonymous],
  );
  const [rows] = await pool.execute("SELECT id, overall_rating, created_at FROM reviews WHERE id = ?", [reviewId]);
  emitRestaurant(req.customer.restaurant_id, "review:new", rows[0]);
  res.status(201).json(rows[0]);
}));

app.get("/api/customer/summary", customerAuth, asyncRoute(async (req, res) => {
  const [orders] = await pool.execute(
    "SELECT id, order_number, status, payment_status, total, created_at FROM orders WHERE restaurant_id = ? AND dining_session_id = ? AND deleted_at IS NULL ORDER BY created_at DESC",
    [req.customer.restaurant_id, req.customer.id],
  );
  const [bills] = await pool.execute(
    "SELECT id, status, subtotal, tax_amount, service_charge, tip_amount, total FROM bill_requests WHERE restaurant_id = ? AND dining_session_id = ?",
    [req.customer.restaurant_id, req.customer.id],
  );
  const [reviews] = await pool.execute(
    `SELECT id, overall_rating, food_rating, service_rating, accuracy_rating, waiting_rating, comments, anonymous, customer_name
     FROM reviews WHERE restaurant_id = ? AND dining_session_id = ?`,
    [req.customer.restaurant_id, req.customer.id],
  );
  const [settingsRows] = await pool.execute("SELECT settings FROM restaurants WHERE id = ?", [req.customer.restaurant_id]);
  res.json({
    sessionStatus: req.customer.status,
    orders,
    bill: bills[0] || null,
    review: reviews[0] || null,
    allowReviewUpdates: Boolean(jsonValue(settingsRows[0]?.settings, {}).allowReviewUpdates),
  });
}));

app.get("/api/admin/me", dashboardAuth, asyncRoute(async (req, res) => {
  if (req.user.role === "developer_admin") {
    return res.json({ user: { id: req.user.userId, name: req.user.name, email: req.user.email, role: req.user.role } });
  }
  const [rows] = await pool.execute(
    `SELECT u.id, u.name, u.email, u.role, r.id AS restaurant_id, r.name AS restaurant_name,
            r.slug, r.phone, r.address, r.currency, r.settings
     FROM users u JOIN restaurants r ON r.id = u.restaurant_id WHERE u.id = ? AND u.restaurant_id = ?`,
    [req.user.userId, req.user.restaurantId],
  );
  if (!rows.length) throw fail(401, "Your account is no longer active.");
  const { restaurant_id, restaurant_name, slug, phone, address, currency, settings, ...user } = rows[0];
  const restaurant = { id: restaurant_id, name: restaurant_name, slug, phone, address, currency, settings: jsonValue(settings, {}) };
  res.json({ user, restaurant });
}));

app.get("/api/platform/restaurants", platformAuth, asyncRoute(async (_req, res) => {
  const [rows] = await pool.execute(
    `SELECT r.id, r.name, r.slug, r.email, r.phone, r.address, r.currency, r.active, r.created_at,
            COUNT(u.id) AS user_count,
            MAX(CASE WHEN u.role = 'restaurant_admin' THEN u.name END) AS admin_name,
            MAX(CASE WHEN u.role = 'restaurant_admin' THEN u.email END) AS admin_email,
            MIN(CASE WHEN u.role = 'restaurant_admin' THEN u.active END) AS admin_active
     FROM restaurants r LEFT JOIN users u ON u.restaurant_id = r.id
     GROUP BY r.id ORDER BY r.created_at DESC`,
  );
  res.json(rows);
}));

app.post("/api/platform/restaurants", platformAuth, asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(2).max(120),
    adminName: z.string().trim().min(2).max(120),
    adminEmail: z.string().trim().email().max(190),
    adminPassword: z.string().min(10).max(100),
    email: z.string().trim().email().max(190),
    phone: z.string().trim().max(40).optional().default(""),
    address: z.string().trim().max(255).optional().default(""),
    currency: z.string().trim().regex(/^[A-Z]{3}$/).default("RWF"),
  }).strict().parse(req.body);
  const restaurantId = id();
  const userId = id();
  const slugBase = input.name.toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "").slice(0, 100) || "restaurant";
  const slug = `${slugBase}-${restaurantId.slice(0, 8)}`;
  const passwordHash = await bcrypt.hash(input.adminPassword, 12);
  await inTransaction(async (connection) => {
    await connection.execute(
      `INSERT INTO restaurants (id, name, slug, email, phone, address, currency, settings, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, TRUE)`,
      [restaurantId, input.name, slug, input.email.toLowerCase(), input.phone || null, input.address || null,
        input.currency, JSON.stringify({ taxPercent: 0, serviceChargePercent: 0, tipOptions: [5, 10, 15], allowReviewUpdates: false })],
    );
    await connection.execute(
      `INSERT INTO users (id, restaurant_id, name, email, password_hash, role)
       VALUES (?, ?, ?, ?, ?, 'restaurant_admin')`,
      [userId, restaurantId, input.adminName, input.adminEmail.toLowerCase(), passwordHash],
    );
  });
  res.status(201).json({
    id: restaurantId, name: input.name, slug, email: input.email.toLowerCase(),
    adminName: input.adminName, adminEmail: input.adminEmail.toLowerCase(), active: 1, user_count: 1,
  });
}));

app.patch("/api/platform/restaurants/:restaurantId", platformAuth, asyncRoute(async (req, res) => {
  const input = z.object({
    active: z.boolean().optional(),
    adminActive: z.boolean().optional(),
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email().max(190).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    address: z.string().trim().max(255).nullable().optional(),
    currency: z.string().trim().regex(/^[A-Z]{3}$/).optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one restaurant field to update.").parse(req.body);
  const { adminActive, ...restaurantFields } = input;
  const fields = Object.keys(restaurantFields);
  const adminUserIds = await inTransaction(async (connection) => {
    const [restaurants] = await connection.execute(
      "SELECT id FROM restaurants WHERE id = ? FOR UPDATE",
      [req.params.restaurantId],
    );
    if (!restaurants.length) throw fail(404, "Restaurant not found.");
    if (fields.length) {
      await connection.execute(
        `UPDATE restaurants SET ${fields.map((field) => `\`${field}\` = ?`).join(", ")} WHERE id = ?`,
        [...fields.map((field) => restaurantFields[field]), req.params.restaurantId],
      );
    }
    if (adminActive === undefined) return [];
    const [admins] = await connection.execute(
      "SELECT id FROM users WHERE restaurant_id = ? AND role = 'restaurant_admin' FOR UPDATE",
      [req.params.restaurantId],
    );
    if (!admins.length) throw fail(409, "This restaurant has no administrator account to update.");
    await connection.execute(
      "UPDATE users SET active = ? WHERE restaurant_id = ? AND role = 'restaurant_admin'",
      [adminActive, req.params.restaurantId],
    );
    return admins.map((admin) => admin.id);
  });
  const [rows] = await pool.execute(
    "SELECT id, name, slug, email, phone, address, currency, active FROM restaurants WHERE id = ?",
    [req.params.restaurantId],
  );
  if (input.active === false || adminActive === false) {
    for (const socket of io.sockets.sockets.values()) {
      if (input.active === false && socket.data.restaurantId === req.params.restaurantId) {
        socket.disconnect(true);
      } else if (adminUserIds.includes(socket.data.userId)) {
        socket.disconnect(true);
      }
    }
  }
  res.json(rows[0]);
}));

app.get("/api/platform/retention", platformAuth, asyncRoute(async (_req, res) => {
  const [runs] = await pool.execute(
    `SELECT id, status, categories_processed, error_message, started_at, finished_at
     FROM retention_job_runs ORDER BY started_at DESC LIMIT 20`,
  );
  const [history] = await pool.execute(
    `SELECT h.id, h.restaurant_id, r.name AS restaurant_name, h.category, h.retention_days,
            h.status, h.records_deleted, h.records_archived, h.details, h.created_at
     FROM retention_history h JOIN restaurants r ON r.id = h.restaurant_id
     ORDER BY h.created_at DESC LIMIT 100`,
  );
  res.json({ runs, history, nextScheduledAt: nextRetentionRunAt(runs[0]) });
}));

app.get("/api/admin/notifications", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const query = z.object({
    filter: z.enum(["all", "unread"]).default("all"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  }).parse(req.query);
  const [unreadRows] = await pool.execute(
    `SELECT COUNT(*) AS count
     FROM notifications n
     LEFT JOIN notification_receipts nr
       ON nr.notification_id = n.id AND nr.user_id = ?
     WHERE n.restaurant_id = ? AND nr.read_at IS NULL AND nr.dismissed_at IS NULL`,
    [req.user.userId, req.user.restaurantId],
  );
  const filter = query.filter === "unread" ? " AND nr.read_at IS NULL" : "";
  const limitValue = Number(query.limit);
  const offsetValue = Number(query.offset);

  const limit = Number.isSafeInteger(limitValue)
    ? Math.min(Math.max(limitValue, 1), 100)
    : 20;

  const offset = Number.isSafeInteger(offsetValue)
    ? Math.max(offsetValue, 0)
    : 0;
  const [rows] = await pool.execute(
    `SELECT n.id, n.event_type, n.related_id, n.payload,
            DATE_FORMAT(DATE_SUB(n.created_at, INTERVAL TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), CURRENT_TIMESTAMP) MINUTE),
              '%Y-%m-%dT%H:%i:%s.000Z') AS created_at,
            (nr.read_at IS NOT NULL) AS is_read
     FROM notifications n
     LEFT JOIN notification_receipts nr
       ON nr.notification_id = n.id AND nr.user_id = ?
     WHERE n.restaurant_id = ? AND nr.dismissed_at IS NULL${filter}
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT ${limit + 1} OFFSET ${offset}`,
    [req.user.userId, req.user.restaurantId],
  );
  const hasMore = rows.length > limit;
  const notifications = rows.slice(0, limit).map((row) => ({
    ...row,
    is_read: Boolean(row.is_read),
    payload: jsonValue(row.payload, {}),
  }));
  res.json({ notifications, unreadCount: Number(unreadRows[0].count), hasMore });
}));

app.patch("/api/admin/notifications/read-all", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  await pool.execute(
    `INSERT INTO notification_receipts (restaurant_id, notification_id, user_id, read_at)
     SELECT n.restaurant_id, n.id, ?, CURRENT_TIMESTAMP
     FROM notifications n
     LEFT JOIN notification_receipts nr
       ON nr.notification_id = n.id AND nr.user_id = ?
     WHERE n.restaurant_id = ? AND nr.dismissed_at IS NULL
     ON DUPLICATE KEY UPDATE read_at = CURRENT_TIMESTAMP`,
    [req.user.userId, req.user.userId, req.user.restaurantId],
  );
  res.json({ success: true });
}));

app.patch("/api/admin/notifications/:notificationId/read", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [result] = await pool.execute(
    `INSERT INTO notification_receipts (restaurant_id, notification_id, user_id, read_at)
     SELECT n.restaurant_id, n.id, ?, CURRENT_TIMESTAMP
     FROM notifications n
     WHERE n.id = ? AND n.restaurant_id = ?
     ON DUPLICATE KEY UPDATE read_at = COALESCE(read_at, CURRENT_TIMESTAMP)`,
    [req.user.userId, req.params.notificationId, req.user.restaurantId],
  );
  if (!result.affectedRows) {
    const [rows] = await pool.execute(
      "SELECT id FROM notifications WHERE id = ? AND restaurant_id = ?",
      [req.params.notificationId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Notification not found.");
  }
  res.json({ success: true });
}));

app.delete("/api/admin/notifications/:notificationId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [result] = await pool.execute(
    `INSERT INTO notification_receipts (restaurant_id, notification_id, user_id, read_at, dismissed_at)
     SELECT n.restaurant_id, n.id, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
     FROM notifications n
     WHERE n.id = ? AND n.restaurant_id = ?
     ON DUPLICATE KEY UPDATE
       read_at = COALESCE(read_at, CURRENT_TIMESTAMP),
       dismissed_at = CURRENT_TIMESTAMP`,
    [req.user.userId, req.params.notificationId, req.user.restaurantId],
  );
  if (!result.affectedRows) {
    const [rows] = await pool.execute(
      "SELECT id FROM notifications WHERE id = ? AND restaurant_id = ?",
      [req.params.notificationId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Notification not found.");
  }
  res.status(204).end();
}));

app.get("/api/admin/overview", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const restaurantId = req.user.restaurantId;
  const today = new Date();
  const dayStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const [counts] = await pool.execute(
    `SELECT COUNT(*) AS total_orders,
      SUM(status = 'pending') AS pending_orders,
      SUM(status IN ('pending','confirmed','preparing','ready')) AS in_progress_orders,
      SUM(status = 'preparing') AS preparing_orders,
      SUM(status = 'served') AS completed_orders
     FROM orders WHERE restaurant_id = ? AND created_at >= ? AND deleted_at IS NULL`,
    [restaurantId, dayStart],
  );
  const [bills] = await pool.execute(
    `SELECT COUNT(*) AS outstanding_count, COALESCE(SUM(total), 0) AS outstanding_total
     FROM bill_requests WHERE restaurant_id = ? AND status IN ('requested','issued','unpaid')`,
    [restaurantId],
  );
  const [sales] = await pool.execute(
    `SELECT COALESCE(SUM(p.amount), 0) AS total_sales, COUNT(p.id) AS paid_bills
     FROM payments p JOIN bill_requests b ON b.id = p.bill_request_id AND b.restaurant_id = p.restaurant_id
     WHERE p.restaurant_id = ? AND b.restaurant_id = ? AND p.status = 'verified' AND p.verified_at >= ?`,
    [restaurantId, restaurantId, dayStart],
  );
  const [rating] = await pool.execute(
    `SELECT AVG(overall_rating) AS average_rating, AVG(food_rating) AS food_rating, AVG(service_rating) AS service_rating,
            AVG(accuracy_rating) AS accuracy_rating, AVG(waiting_rating) AS waiting_rating, COUNT(*) AS review_count
     FROM reviews WHERE restaurant_id = ?`,
    [restaurantId],
  );
  const [recentReviews] = await pool.execute(
    `SELECT rv.id, rv.overall_rating, rv.food_rating, rv.service_rating, rv.accuracy_rating, rv.waiting_rating,
            rv.comments, rv.customer_name, rv.anonymous, rv.admin_response, rv.created_at, t.table_number
     FROM reviews rv JOIN dining_sessions ds ON ds.id = rv.dining_session_id AND ds.restaurant_id = rv.restaurant_id
     JOIN restaurant_tables t ON t.id = ds.table_id AND t.restaurant_id = ds.restaurant_id
     WHERE rv.restaurant_id = ? ORDER BY rv.created_at DESC LIMIT 5`,
    [restaurantId],
  );
  const [latestOrders] = await pool.execute(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.total, o.created_at, t.table_number
     FROM orders o JOIN restaurant_tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
     WHERE o.restaurant_id = ? AND o.status NOT IN ('served','cancelled') AND o.deleted_at IS NULL
     ORDER BY o.created_at LIMIT 5`,
    [restaurantId],
  );
  const [serviceRequests] = await pool.execute(
    "SELECT COUNT(*) AS pending_service FROM service_requests WHERE restaurant_id = ? AND status = 'pending'",
    [restaurantId],
  );
  res.json({
    orders: counts[0],
    bills: bills[0],
    sales: sales[0],
    ratings: rating[0],
    recentReviews,
    latestOrders,
    pendingServiceRequests: serviceRequests[0].pending_service,
  });
}));

app.get("/api/admin/orders", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const query = z.object({
    status: z.enum(["pending", "confirmed", "preparing", "ready", "served", "cancelled"]).optional(),
    table: z.string().max(20).optional(),
    number: z.string().max(24).optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }).parse(req.query);
  const conditions = ["o.restaurant_id = ?", "o.deleted_at IS NULL"];
  const values = [req.user.restaurantId];
  if (query.status) { conditions.push("o.status = ?"); values.push(query.status); }
  if (query.table) { conditions.push("t.table_number = ?"); values.push(query.table); }
  if (query.number) { conditions.push("o.order_number LIKE ?"); values.push(`%${query.number}%`); }
  if (query.date) { conditions.push("DATE(o.created_at) = ?"); values.push(query.date); }
  const [orders] = await pool.execute(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.subtotal, o.tax_amount, o.service_charge, o.total, o.created_at,
            t.table_number, u.name AS last_changed_by
     FROM orders o JOIN restaurant_tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
     LEFT JOIN (
       SELECT order_id, restaurant_id, changed_by
       FROM (
         SELECT order_id, restaurant_id, changed_by,
                ROW_NUMBER() OVER (
                  PARTITION BY order_id, restaurant_id
                  ORDER BY changed_at DESC, id DESC
                ) AS rn
         FROM order_status_history
       ) ranked
       WHERE rn = 1
     ) h ON h.order_id = o.id AND h.restaurant_id = o.restaurant_id
     LEFT JOIN users u ON u.id = h.changed_by
     WHERE ${conditions.join(" AND ")} ORDER BY o.created_at DESC LIMIT 200`,
    values,
  );
  if (!orders.length) return res.json([]);
  const orderIds = orders.map((order) => order.id);
  const [items] = await pool.query(
    `SELECT order_id, item_name, quantity, unit_price, customization, special_instructions
     FROM order_items WHERE restaurant_id = ? AND order_id IN (${orderIds.map(() => "?").join(",")}) ORDER BY item_name`,
    [req.user.restaurantId, ...orderIds],
  );
  res.json(orders.map((order) => ({
    ...order,
    delayed: order.status === "pending" && Date.now() - new Date(order.created_at).getTime() > 10 * 60 * 1000,
    items: items.filter((item) => item.order_id === order.id),
  })));
}));

app.get("/api/admin/orders/:orderId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [orders] = await pool.execute(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.subtotal, o.tax_amount, o.service_charge, o.total, o.created_at,
            t.table_number, u.name AS last_changed_by
     FROM orders o
     JOIN restaurant_tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
     LEFT JOIN (
       SELECT order_id, restaurant_id, changed_by
       FROM (
         SELECT order_id, restaurant_id, changed_by,
                ROW_NUMBER() OVER (
                  PARTITION BY order_id, restaurant_id
                  ORDER BY changed_at DESC, id DESC
                ) AS rn
         FROM order_status_history
       ) ranked
       WHERE rn = 1
     ) h ON h.order_id = o.id AND h.restaurant_id = o.restaurant_id
     LEFT JOIN users u ON u.id = h.changed_by
     WHERE o.id = ? AND o.restaurant_id = ? AND o.deleted_at IS NULL`,
    [req.params.orderId, req.user.restaurantId],
  );
  if (!orders.length) throw fail(404, "Order not found.");
  const [items] = await pool.execute(
    `SELECT item_name, quantity, unit_price, customization, special_instructions
     FROM order_items WHERE restaurant_id = ? AND order_id = ? ORDER BY item_name`,
    [req.user.restaurantId, req.params.orderId],
  );
  res.json({
    ...orders[0],
    delayed: orders[0].status === "pending" && Date.now() - new Date(orders[0].created_at).getTime() > 10 * 60 * 1000,
    items,
  });
}));

const validTransitions = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["served", "cancelled"],
  served: [],
  cancelled: [],
};

app.patch("/api/admin/orders/:orderId/status", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const { status } = z.object({ status: z.enum(["confirmed", "preparing", "ready", "served", "cancelled"]) }).parse(req.body);
  const result = await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT id, dining_session_id, order_number, status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.orderId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Order not found.");
    const order = rows[0];
    if (!validTransitions[order.status].includes(status)) throw fail(409, `An order cannot move from ${order.status} to ${status}.`);
    await connection.execute("UPDATE orders SET status = ? WHERE id = ?", [status, order.id]);
    await connection.execute(
      "INSERT INTO order_status_history (id, restaurant_id, order_id, changed_by, old_status, new_status) VALUES (?, ?, ?, ?, ?, ?)",
      [id(), req.user.restaurantId, order.id, req.user.userId, order.status, status],
    );
    await adminAudit(req, "order.status_changed", "order", order.id, { from: order.status, to: status }, connection);
    return { ...order, oldStatus: order.status, status };
  });
  const [orderRows] = await pool.execute(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.subtotal, o.tax_amount, o.service_charge, o.total, o.created_at,
            t.table_number FROM orders o JOIN restaurant_tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
     WHERE o.id = ? AND o.restaurant_id = ?`,
    [result.id, req.user.restaurantId],
  );
  const [items] = await pool.execute(
    "SELECT item_name, quantity, unit_price, customization, special_instructions FROM order_items WHERE restaurant_id = ? AND order_id = ?",
    [req.user.restaurantId, result.id],
  );
  const updated = { ...orderRows[0], items };
  emitRestaurant(req.user.restaurantId, "order:update", updated);
  emitCustomer(result.dining_session_id, "order:update", updated);
  res.json(updated);
}));

app.delete("/api/admin/orders/:orderId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const deleted = await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT id, dining_session_id, order_number, status FROM orders WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.orderId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Order not found.");
    const order = rows[0];
    if (order.status !== "cancelled") throw fail(409, "Only cancelled orders can be deleted.");
    await connection.execute(
      "SELECT id FROM dining_sessions WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [order.dining_session_id, req.user.restaurantId],
    );
    const [bills] = await connection.execute(
      "SELECT id FROM bill_requests WHERE dining_session_id = ? AND restaurant_id = ? LIMIT 1",
      [order.dining_session_id, req.user.restaurantId],
    );
    if (bills.length) throw fail(409, "This visit has a bill record. Keep the order for billing and historical reporting.");
    await adminAudit(req, "order.deleted", "order", order.id, { orderNumber: order.order_number }, connection);
    await connection.execute("UPDATE orders SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND restaurant_id = ? AND deleted_at IS NULL", [order.id, req.user.restaurantId]);
    return order;
  });
  emitRestaurant(req.user.restaurantId, "order:delete", { id: deleted.id });
  emitCustomer(deleted.dining_session_id, "order:update", { id: deleted.id, status: "deleted" });
  res.status(204).end();
}));

app.get("/api/admin/tables", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT t.id, t.table_number, t.qr_id, t.active, t.created_at,
            (SELECT COUNT(*) FROM dining_sessions s WHERE s.restaurant_id = t.restaurant_id AND s.table_id = t.id AND s.status = 'open') AS has_open_session,
            EXISTS(SELECT 1 FROM dining_sessions s WHERE s.restaurant_id = t.restaurant_id AND s.table_id = t.id) AS has_history
     FROM restaurant_tables t WHERE t.restaurant_id = ? ORDER BY CAST(t.table_number AS UNSIGNED), t.table_number`,
    [req.user.restaurantId],
  );
  res.json(rows);
}));

app.post("/api/admin/tables", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const { tableNumber } = z.object({ tableNumber: z.string().trim().min(1).max(20) }).parse(req.body);
  const tableId = id();
  const qrId = id();
  await pool.execute(
    "INSERT INTO restaurant_tables (id, restaurant_id, table_number, qr_id) VALUES (?, ?, ?, ?)",
    [tableId, req.user.restaurantId, tableNumber, qrId],
  );
  await adminAudit(req, "table.created", "table", tableId);
  res.status(201).json({ id: tableId, table_number: tableNumber, qr_id: qrId, active: 1 });
}));

app.patch("/api/admin/tables/:tableId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    tableNumber: z.string().trim().min(1).max(20).optional(),
    active: z.boolean().optional(),
  }).refine((value) => value.tableNumber !== undefined || value.active !== undefined).parse(req.body);
  const [rows] = await pool.execute(
    "SELECT id, table_number, active FROM restaurant_tables WHERE id = ? AND restaurant_id = ?",
    [req.params.tableId, req.user.restaurantId],
  );
  if (!rows.length) throw fail(404, "Table not found.");
  if (input.active === false) {
    const [sessions] = await pool.execute(
      "SELECT COUNT(*) AS count FROM dining_sessions WHERE restaurant_id = ? AND table_id = ? AND status = 'open'",
      [req.user.restaurantId, req.params.tableId],
    );
    if (Number(sessions[0].count) > 0) throw fail(409, "This table has a guest session in progress. Deactivate it after the visit is complete.");
  }
  await pool.execute(
    "UPDATE restaurant_tables SET table_number = ?, active = ? WHERE id = ? AND restaurant_id = ?",
    [input.tableNumber ?? rows[0].table_number, input.active ?? Boolean(rows[0].active), req.params.tableId, req.user.restaurantId],
  );
  await adminAudit(req, input.active === undefined ? "table.updated" : "table.activation_changed", "table", req.params.tableId, input);
  const [updated] = await pool.execute("SELECT id, table_number, qr_id, active FROM restaurant_tables WHERE id = ?", [req.params.tableId]);
  res.json(updated[0]);
}));

app.delete("/api/admin/tables/:tableId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  await inTransaction(async (connection) => {
    const [tables] = await connection.execute(
      "SELECT id FROM restaurant_tables WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.tableId, req.user.restaurantId],
    );
    if (!tables.length) throw fail(404, "Table not found.");
    const [sessions] = await connection.execute(
      "SELECT id FROM dining_sessions WHERE table_id = ? AND restaurant_id = ? LIMIT 1",
      [req.params.tableId, req.user.restaurantId],
    );
    if (sessions.length) throw fail(409, "This table has visit history. Deactivate it to preserve the associated records.");
    await adminAudit(req, "table.deleted", "table", req.params.tableId, null, connection);
    await connection.execute("DELETE FROM restaurant_tables WHERE id = ? AND restaurant_id = ?", [req.params.tableId, req.user.restaurantId]);
  });
  res.status(204).end();
}));

app.post("/api/admin/tables/:tableId/regenerate-qr", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const qrId = id();
  const [result] = await pool.execute(
    "UPDATE restaurant_tables SET qr_id = ? WHERE id = ? AND restaurant_id = ?",
    [qrId, req.params.tableId, req.user.restaurantId],
  );
  if (!result.affectedRows) throw fail(404, "Table not found.");
  await adminAudit(req, "table.qr_regenerated", "table", req.params.tableId);
  res.json({ qr_id: qrId });
}));

app.get("/api/admin/categories", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    "SELECT id, name, description, sort_order FROM menu_categories WHERE restaurant_id = ? ORDER BY sort_order, name",
    [req.user.restaurantId],
  );
  res.json(rows);
}));

app.post("/api/admin/categories", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(255).optional().default(""),
    sortOrder: z.number().int().min(0).max(10000).optional().default(0),
  }).parse(req.body);
  const categoryId = id();
  await pool.execute(
    "INSERT INTO menu_categories (id, restaurant_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)",
    [categoryId, req.user.restaurantId, input.name, input.description || null, input.sortOrder],
  );
  await adminAudit(req, "category.created", "menu_category", categoryId);
  res.status(201).json({ id: categoryId, name: input.name, description: input.description, sort_order: input.sortOrder });
}));

app.patch("/api/admin/categories/:categoryId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(255).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
  }).refine((value) => Object.keys(value).length > 0).parse(req.body);
  const [rows] = await pool.execute("SELECT * FROM menu_categories WHERE id = ? AND restaurant_id = ?", [req.params.categoryId, req.user.restaurantId]);
  if (!rows.length) throw fail(404, "Category not found.");
  const category = rows[0];
  await pool.execute(
    "UPDATE menu_categories SET name = ?, description = ?, sort_order = ? WHERE id = ? AND restaurant_id = ?",
    [input.name ?? category.name, input.description ?? category.description ?? "", input.sortOrder ?? category.sort_order, category.id, req.user.restaurantId],
  );
  await adminAudit(req, "category.updated", "menu_category", category.id);
  res.json({ id: category.id, name: input.name ?? category.name, description: input.description ?? category.description, sort_order: input.sortOrder ?? category.sort_order });
}));

app.delete("/api/admin/categories/:categoryId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [items] = await pool.execute("SELECT COUNT(*) AS count FROM menu_items WHERE category_id = ? AND restaurant_id = ?", [req.params.categoryId, req.user.restaurantId]);
  if (Number(items[0].count)) throw fail(409, "Move or delete this category's menu items before deleting it.");
  const [result] = await pool.execute("DELETE FROM menu_categories WHERE id = ? AND restaurant_id = ?", [req.params.categoryId, req.user.restaurantId]);
  if (!result.affectedRows) throw fail(404, "Category not found.");
  await adminAudit(req, "category.deleted", "menu_category", req.params.categoryId);
  res.status(204).end();
}));

app.get("/api/admin/items", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT i.id, i.category_id, c.name AS category_name, i.name, i.description, i.price, i.image_url,
            i.availability, i.customization_options
     FROM menu_items i JOIN menu_categories c ON c.id = i.category_id
     WHERE i.restaurant_id = ? ORDER BY c.sort_order, c.name, i.name`,
    [req.user.restaurantId],
  );
  res.json(rows.map((item) => ({ ...item, customization_options: jsonValue(item.customization_options, []) })));
}));

const menuImageUrl = z.string().trim().max(500).refine((value) => {
  if (!value) return true;
  if (/^\/uploads\/[A-Za-z0-9-]+\.(?:jpe?g|png|webp)$/i.test(value)) return true;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}, "Enter a valid image URL or upload an image.");

const menuItemInput = z.object({
  categoryId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1500).optional().default(""),
  price: z.number().min(0).max(99999999),
  imageUrl: menuImageUrl.optional().default(""),
  availability: z.enum(["available", "unavailable", "sold_out"]).default("available"),
  customizationOptions: z.array(z.string().trim().min(1).max(100)).max(20).optional().default([]),
});

app.post("/api/admin/items", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = menuItemInput.parse(req.body);
  const [categories] = await pool.execute("SELECT id FROM menu_categories WHERE id = ? AND restaurant_id = ?", [input.categoryId, req.user.restaurantId]);
  if (!categories.length) throw fail(400, "Choose a category belonging to this restaurant.");
  const itemId = id();
  await pool.execute(
    `INSERT INTO menu_items (id, restaurant_id, category_id, name, description, price, image_url, availability, customization_options)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [itemId, req.user.restaurantId, input.categoryId, input.name, input.description || null, input.price.toFixed(2),
      input.imageUrl || null, input.availability, JSON.stringify(input.customizationOptions)],
  );
  await adminAudit(req, "menu_item.created", "menu_item", itemId);
  res.status(201).json({ id: itemId, ...input });
}));

app.patch("/api/admin/items/:itemId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = menuItemInput.partial().parse(req.body);
  if (!Object.keys(input).length) throw fail(400, "Provide at least one menu item field to update.");
  const [rows] = await pool.execute("SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?", [req.params.itemId, req.user.restaurantId]);
  if (!rows.length) throw fail(404, "Menu item not found.");
  const item = rows[0];
  const updated = { ...item, ...input };
  const [categories] = await pool.execute("SELECT id FROM menu_categories WHERE id = ? AND restaurant_id = ?", [updated.categoryId ?? updated.category_id, req.user.restaurantId]);
  if (!categories.length) throw fail(400, "Choose a category belonging to this restaurant.");
  await pool.execute(
    `UPDATE menu_items SET category_id = ?, name = ?, description = ?, price = ?, image_url = ?, availability = ?, customization_options = ?
     WHERE id = ? AND restaurant_id = ?`,
    [updated.categoryId ?? updated.category_id, updated.name, updated.description || null, Number(updated.price).toFixed(2),
      updated.imageUrl ?? updated.image_url ?? null, updated.availability,
      JSON.stringify(updated.customizationOptions ?? updated.customization_options ?? []), item.id, req.user.restaurantId],
  );
  await adminAudit(req, "menu_item.updated", "menu_item", item.id);
  res.json({ id: item.id, ...input });
}));

app.delete("/api/admin/items/:itemId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  await inTransaction(async (connection) => {
    const [items] = await connection.execute("SELECT id FROM menu_items WHERE id = ? AND restaurant_id = ? FOR UPDATE", [req.params.itemId, req.user.restaurantId]);
    if (!items.length) throw fail(404, "Menu item not found.");
    await connection.execute("UPDATE order_items SET menu_item_id = NULL WHERE restaurant_id = ? AND menu_item_id = ?", [req.user.restaurantId, req.params.itemId]);
    await connection.execute("DELETE FROM menu_items WHERE id = ? AND restaurant_id = ?", [req.params.itemId, req.user.restaurantId]);
    await adminAudit(req, "menu_item.deleted", "menu_item", req.params.itemId, null, connection);
  });
  res.status(204).end();
}));

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      return callback(fail(400, "Upload a JPG, PNG, or WebP image."));
    }
    callback(null, true);
  },
});

app.post("/api/admin/upload", adminAuth, requireRole("staff"), imageUpload.single("image"), asyncRoute(async (req, res) => {
  if (!req.file) throw fail(400, "Choose an image to upload.");
  const detected = await fileTypeFromBuffer(req.file.buffer);
  if (!detected || !["image/jpeg", "image/png", "image/webp"].includes(detected.mime)) {
    throw fail(400, "The file contents are not a supported JPG, PNG, or WebP image.");
  }
  const filename = `${randomUUID()}.${detected.ext}`;
  await fs.promises.writeFile(path.join(uploadDir, filename), req.file.buffer, { flag: "wx" });
  res.status(201).json({ imageUrl: `/uploads/${filename}` });
}));

app.get("/api/admin/bills", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [bills] = await pool.execute(
    `SELECT b.id, b.status, b.subtotal, b.tax_amount, b.service_charge, b.tip_amount, b.total, b.requested_at, b.updated_at,
            s.id AS session_id, s.status AS session_status, t.table_number
     FROM bill_requests b JOIN dining_sessions s ON s.id = b.dining_session_id AND s.restaurant_id = b.restaurant_id
     JOIN restaurant_tables t ON t.id = s.table_id AND t.restaurant_id = s.restaurant_id
     WHERE b.restaurant_id = ? ORDER BY b.requested_at DESC LIMIT 200`,
    [req.user.restaurantId],
  );
  res.json(bills);
}));

app.get("/api/admin/bills/:billId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [bills] = await pool.execute(
    `SELECT b.*, s.id AS session_id, t.table_number FROM bill_requests b
     JOIN dining_sessions s ON s.id = b.dining_session_id AND s.restaurant_id = b.restaurant_id
     JOIN restaurant_tables t ON t.id = s.table_id AND t.restaurant_id = s.restaurant_id
     WHERE b.id = ? AND b.restaurant_id = ?`,
    [req.params.billId, req.user.restaurantId],
  );
  if (!bills.length) throw fail(404, "Bill not found.");
  const [orders] = await pool.execute(
    "SELECT id, order_number, status, payment_status, subtotal, tax_amount, service_charge, total, created_at FROM orders WHERE restaurant_id = ? AND dining_session_id = ? AND status <> 'cancelled' AND deleted_at IS NULL ORDER BY created_at",
    [req.user.restaurantId, bills[0].session_id],
  );
  const [payments] = await pool.execute("SELECT amount, payment_method, transaction_reference, status, created_at, verified_at FROM payments WHERE restaurant_id = ? AND bill_request_id = ? ORDER BY created_at", [req.user.restaurantId, req.params.billId]);
  let items = [];
  if (orders.length) {
    const ids = orders.map((order) => order.id);
    [items] = await pool.query(
      `SELECT order_id, item_name, quantity, unit_price, customization, special_instructions FROM order_items WHERE restaurant_id = ? AND order_id IN (${ids.map(() => "?").join(",")})`,
      [req.user.restaurantId, ...ids],
    );
  }
  res.json({ ...bills[0], orders: orders.map((order) => ({ ...order, items: items.filter((item) => item.order_id === order.id) })), payments });
}));

app.patch("/api/admin/bills/:billId/status", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    status: z.enum(["issued", "paid", "unpaid"]),
    paymentMethod: z.string().trim().min(2).max(50).optional(),
    transactionReference: z.string().trim().max(120).optional(),
  }).parse(req.body);
  if (input.status === "paid" && !input.paymentMethod) throw fail(400, "Choose the verified payment method before confirming payment.");
  const bill = await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT * FROM bill_requests WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.billId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Bill not found.");
    const current = rows[0];
    if (current.status === "paid") throw fail(409, "This bill is already marked as paid.");
    if (input.status === "paid") {
      await connection.execute(
        `INSERT INTO payments (id, restaurant_id, bill_request_id, amount, payment_method, transaction_reference, status, verified_by, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, 'verified', ?, CURRENT_TIMESTAMP)`,
        [id(), req.user.restaurantId, current.id, current.total, input.paymentMethod, input.transactionReference || null, req.user.userId],
      );
      await connection.execute(
        `UPDATE orders SET payment_status = 'paid'
         WHERE restaurant_id = ? AND dining_session_id = ? AND status <> 'cancelled' AND deleted_at IS NULL`,
        [req.user.restaurantId, current.dining_session_id],
      );
      await connection.execute("UPDATE dining_sessions SET status = 'completed', closed_at = CURRENT_TIMESTAMP WHERE id = ?", [current.dining_session_id]);
    }
    await connection.execute("UPDATE bill_requests SET status = ? WHERE id = ?", [input.status, current.id]);
    await adminAudit(req, "bill.status_changed", "bill", current.id, { status: input.status, paymentMethod: input.paymentMethod || null }, connection);
    return { ...current, status: input.status };
  });
  emitCustomer(bill.dining_session_id, "bill:update", { id: bill.id, status: input.status, total: bill.total });
  emitRestaurant(req.user.restaurantId, "bill:update", { id: bill.id, status: input.status, total: bill.total });
  res.json({ id: bill.id, status: input.status, total: bill.total });
}));

app.delete("/api/admin/bills/:billId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const bill = await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT id, dining_session_id, status FROM bill_requests WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.billId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Bill not found.");
    if (rows[0].status === "paid") throw fail(409, "Paid bills are financial records and cannot be deleted.");
    const [payments] = await connection.execute(
      "SELECT id FROM payments WHERE restaurant_id = ? AND bill_request_id = ? LIMIT 1",
      [req.user.restaurantId, rows[0].id],
    );
    if (payments.length) throw fail(409, "This bill has a payment record and cannot be deleted.");
    await adminAudit(req, "bill.deleted", "bill", rows[0].id, { status: rows[0].status }, connection);
    await connection.execute("DELETE FROM bill_requests WHERE id = ? AND restaurant_id = ?", [rows[0].id, req.user.restaurantId]);
    return rows[0];
  });
  emitCustomer(bill.dining_session_id, "bill:update", { id: bill.id, status: "deleted" });
  emitRestaurant(req.user.restaurantId, "bill:delete", { id: bill.id });
  res.status(204).end();
}));

app.get("/api/admin/service-requests", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const status = z.enum(["pending", "handled"]).optional().parse(req.query.status);
  const values = [req.user.restaurantId];
  let filter = "";
  if (status) { filter = " AND sr.status = ?"; values.push(status); }
  const [rows] = await pool.execute(
    `SELECT sr.id, sr.dining_session_id, sr.request_type, sr.description, sr.status, sr.created_at, sr.handled_at, t.table_number
     FROM service_requests sr JOIN restaurant_tables t ON t.id = sr.table_id AND t.restaurant_id = sr.restaurant_id
     WHERE sr.restaurant_id = ?${filter} ORDER BY sr.created_at DESC LIMIT 200`,
    values,
  );
  res.json(rows);
}));

app.get("/api/admin/service-requests/:requestId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT sr.id, sr.dining_session_id, sr.request_type, sr.description, sr.status,
            sr.created_at, sr.handled_at, t.table_number
     FROM service_requests sr
     JOIN restaurant_tables t ON t.id = sr.table_id AND t.restaurant_id = sr.restaurant_id
     WHERE sr.id = ? AND sr.restaurant_id = ?`,
    [req.params.requestId, req.user.restaurantId],
  );
  if (!rows.length) throw fail(404, "Service request not found.");
  res.json(rows[0]);
}));

app.patch("/api/admin/service-requests/:requestId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const { status } = z.object({ status: z.enum(["pending", "handled"]) }).parse(req.body);
  const [result] = await pool.execute(
    "UPDATE service_requests SET status = ?, handled_at = IF(? = 'handled', CURRENT_TIMESTAMP, NULL) WHERE id = ? AND restaurant_id = ?",
    [status, status, req.params.requestId, req.user.restaurantId],
  );
  if (!result.affectedRows) throw fail(404, "Service request not found.");
  const [rows] = await pool.execute("SELECT id, dining_session_id, status, request_type, description FROM service_requests WHERE id = ?", [req.params.requestId]);
  await adminAudit(req, "service_request.status_changed", "service_request", req.params.requestId, { status });
  emitCustomer(rows[0].dining_session_id, "service:update", rows[0]);
  emitRestaurant(req.user.restaurantId, "service:update", rows[0]);
  res.json(rows[0]);
}));

app.get("/api/admin/reviews", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const query = z.object({
    rating: z.coerce.number().int().min(1).max(5).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }).parse(req.query);
  const conditions = ["rv.restaurant_id = ?"];
  const values = [req.user.restaurantId];
  if (query.rating) { conditions.push("rv.overall_rating = ?"); values.push(query.rating); }
  if (query.from) { conditions.push("DATE(rv.created_at) >= ?"); values.push(query.from); }
  if (query.to) { conditions.push("DATE(rv.created_at) <= ?"); values.push(query.to); }
  const [reviews] = await pool.execute(
    `SELECT rv.id, rv.food_rating, rv.service_rating, rv.accuracy_rating, rv.waiting_rating,
            rv.overall_rating, rv.comments, rv.customer_name, rv.anonymous, rv.admin_response, rv.created_at, t.table_number
     FROM reviews rv JOIN dining_sessions s ON s.id = rv.dining_session_id AND s.restaurant_id = rv.restaurant_id
     JOIN restaurant_tables t ON t.id = s.table_id AND t.restaurant_id = s.restaurant_id
     WHERE ${conditions.join(" AND ")} ORDER BY rv.created_at DESC LIMIT 300`,
    values,
  );
  res.json(reviews);
}));

app.patch("/api/admin/reviews/:reviewId/response", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const { response } = z.object({ response: z.string().trim().min(1).max(2000) }).parse(req.body);
  const [result] = await pool.execute("UPDATE reviews SET admin_response = ? WHERE id = ? AND restaurant_id = ?", [response, req.params.reviewId, req.user.restaurantId]);
  if (!result.affectedRows) throw fail(404, "Review not found.");
  await adminAudit(req, "review.responded", "review", req.params.reviewId);
  res.json({ id: req.params.reviewId, admin_response: response });
}));

app.delete("/api/admin/reviews/:reviewId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT id FROM reviews WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.reviewId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Review not found.");
    await adminAudit(req, "review.deleted", "review", req.params.reviewId, null, connection);
    await connection.execute("DELETE FROM reviews WHERE id = ? AND restaurant_id = ?", [req.params.reviewId, req.user.restaurantId]);
  });
  res.status(204).end();
}));

app.get("/api/admin/reports", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const period = z.enum(["daily", "weekly", "monthly"]).default("weekly").parse(req.query.period);
  const days = { daily: 0, weekly: 6, monthly: 29 }[period];
  const [summary] = await pool.execute(
    `SELECT COUNT(*) AS total_orders, COALESCE(SUM(IF(status <> 'cancelled', total, 0)), 0) AS gross_revenue,
            COALESCE(AVG(IF(status <> 'cancelled', total, NULL)), 0) AS average_order_value,
            SUM(status = 'cancelled') AS cancelled_orders
     FROM orders WHERE restaurant_id = ? AND created_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY) AND deleted_at IS NULL`,
    [req.user.restaurantId, days],
  );
  const [payments] = await pool.execute(
    `SELECT COALESCE(SUM(p.amount), 0) AS paid_revenue, COUNT(DISTINCT b.id) AS paid_bills
     FROM payments p JOIN bill_requests b ON b.id = p.bill_request_id AND b.restaurant_id = p.restaurant_id
     WHERE p.restaurant_id = ? AND b.restaurant_id = ? AND p.status = 'verified' AND p.verified_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY)`,
    [req.user.restaurantId, req.user.restaurantId, days],
  );
  const [popularItems] = await pool.execute(
    `SELECT oi.item_name, SUM(oi.quantity) AS quantity, SUM(oi.unit_price * oi.quantity) AS revenue
     FROM order_items oi JOIN orders o ON o.id = oi.order_id AND o.restaurant_id = oi.restaurant_id
     WHERE oi.restaurant_id = ? AND o.restaurant_id = ? AND o.status <> 'cancelled' AND o.deleted_at IS NULL AND o.created_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY)
     GROUP BY oi.item_name ORDER BY quantity DESC LIMIT 8`,
    [req.user.restaurantId, req.user.restaurantId, days],
  );
  const [trends] = await pool.execute(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS date, AVG(overall_rating) AS average_rating, COUNT(*) AS review_count
     FROM reviews WHERE restaurant_id = ? AND created_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY)
     GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d') ORDER BY DATE_FORMAT(created_at, '%Y-%m-%d')`,
    [req.user.restaurantId, days],
  );
  const [customerActivity] = await pool.execute(
    `SELECT DATE_FORMAT(started_at, '%Y-%m-%d') AS date, COUNT(*) AS visits
     FROM dining_sessions
     WHERE restaurant_id = ? AND started_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY)
     GROUP BY DATE_FORMAT(started_at, '%Y-%m-%d') ORDER BY DATE_FORMAT(started_at, '%Y-%m-%d')`,
    [req.user.restaurantId, days],
  );
  const [serviceRequests] = await pool.execute(
    `SELECT request_type, status, COUNT(*) AS count
     FROM service_requests
     WHERE restaurant_id = ? AND created_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY)
     GROUP BY request_type, status ORDER BY request_type, status`,
    [req.user.restaurantId, days],
  );
  const [byStatus] = await pool.execute(
    `SELECT status, COUNT(*) AS count FROM orders
     WHERE restaurant_id = ? AND created_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY) AND deleted_at IS NULL
     GROUP BY status`,
    [req.user.restaurantId, days],
  );
  const [billsByPaymentStatus] = await pool.execute(
    `SELECT IF(status = 'paid', 'paid', 'unpaid') AS payment_status, COUNT(*) AS count,
            COALESCE(SUM(total), 0) AS total
     FROM bill_requests WHERE restaurant_id = ? AND requested_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY)
     GROUP BY IF(status = 'paid', 'paid', 'unpaid')`,
    [req.user.restaurantId, days],
  );
  res.json({ period, summary: summary[0], payments: payments[0], popularItems, satisfaction: trends, customerActivity, serviceRequests, ordersByStatus: byStatus, billsByPaymentStatus });
}));

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

app.get("/api/admin/reports.csv", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const period = z.enum(["daily", "weekly", "monthly"]).default("weekly").parse(req.query.period);
  const days = { daily: 0, weekly: 6, monthly: 29 }[period];
  const [rows] = await pool.execute(
    `SELECT o.order_number, t.table_number, o.status, o.payment_status, o.subtotal, o.tax_amount, o.service_charge, o.total, o.created_at
     FROM orders o JOIN restaurant_tables t ON t.id = o.table_id AND t.restaurant_id = o.restaurant_id
     WHERE o.restaurant_id = ? AND o.created_at >= DATE_SUB(CURRENT_DATE, INTERVAL ? DAY) AND o.deleted_at IS NULL
     ORDER BY o.created_at DESC`,
    [req.user.restaurantId, days],
  );
  const body = [
    ["Order", "Table", "Status", "Subtotal", "Tax", "Service charge", "Total", "Created at"],
    ...rows.map((row) => [row.order_number, row.table_number, row.status, row.subtotal, row.tax_amount, row.service_charge, row.total, row.created_at]),
  ].map((line) => line.map(csvCell).join(",")).join("\r\n");
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="dine-dash-${period}-report.csv"` });
  res.send(`\uFEFF${body}`);
}));

app.patch("/api/admin/restaurant", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(40).optional().default(""),
    address: z.string().trim().max(255).optional().default(""),
    currency: z.string().trim().regex(/^[A-Z]{3}$/),
    taxPercent: z.number().min(0).max(100),
    serviceChargePercent: z.number().min(0).max(100),
    tipOptions: z.array(z.number().int().min(1).max(100)).max(8)
      .refine((values) => new Set(values).size === values.length, "Tip percentages must be unique."),
    allowReviewUpdates: z.boolean().default(false),
  }).parse(req.body);
  await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT settings FROM restaurants WHERE id = ? FOR UPDATE",
      [req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Restaurant workspace not found.");
    const existingSettings = jsonValue(rows[0].settings, {});
    await connection.execute(
      "UPDATE restaurants SET name = ?, phone = ?, address = ?, currency = ?, settings = ? WHERE id = ?",
      [input.name, input.phone || null, input.address || null, input.currency,
        JSON.stringify({ ...existingSettings, taxPercent: input.taxPercent, serviceChargePercent: input.serviceChargePercent, tipOptions: input.tipOptions, allowReviewUpdates: input.allowReviewUpdates }),
        req.user.restaurantId],
    );
  });
  await adminAudit(req, "restaurant.settings_updated", "restaurant", req.user.restaurantId);
  res.json({ id: req.user.restaurantId, ...input });
}));

app.get("/api/admin/retention", adminAuth, requireRole("restaurant_admin"), asyncRoute(async (req, res) => {
  const [lastRun] = await pool.execute(
    `SELECT status, categories_processed, error_message, started_at, finished_at
     FROM retention_job_runs ORDER BY started_at DESC LIMIT 1`,
  );
  const nextScheduledAt = nextRetentionRunAt(lastRun[0]);
  const [rows] = await pool.execute(
    `SELECT category, enabled, retention_days, updated_at
     FROM retention_policies WHERE restaurant_id = ?`,
    [req.user.restaurantId],
  );
  const stored = new Map(rows.map((row) => [row.category, row]));
  const policies = await Promise.all(retentionCategories.map(async (category) => {
    const policy = stored.get(category);
    const retentionDays = policy?.retention_days == null ? null : Number(policy.retention_days);
    return {
      category,
      label: retentionLabels[category],
      enabled: Boolean(policy?.enabled),
      retentionDays,
      updatedAt: policy?.updated_at || null,
      preview: await retentionPreview(req.user.restaurantId, category, retentionDays, nextScheduledAt),
    };
  }));
  const [history] = await pool.execute(
    `SELECT id, category, retention_days, status, records_deleted, records_archived,
            details, created_at
     FROM retention_history WHERE restaurant_id = ?
     ORDER BY created_at DESC LIMIT 50`,
    [req.user.restaurantId],
  );
  const [archiveCount] = await pool.execute(
    "SELECT COUNT(*) AS count FROM billing_retention_archive WHERE restaurant_id = ?",
    [req.user.restaurantId],
  );
  res.json({
    policies,
    history,
    lastRun: lastRun[0] || null,
    billingArchiveCount: Number(archiveCount[0].count),
    nextScheduledAt,
  });
}));

app.patch("/api/admin/retention/:category", adminAuth, requireRole("restaurant_admin"), asyncRoute(async (req, res) => {
  const category = z.enum(retentionCategories).parse(req.params.category);
  const input = z.object({
    enabled: z.boolean(),
    retentionDays: z.number().int().min(1).max(36500).nullable(),
  }).strict().refine((value) => !value.enabled || value.retentionDays !== null,
    "Choose a retention duration before enabling automatic deletion.").parse(req.body);
  await pool.execute(
    `INSERT INTO retention_policies (restaurant_id, category, enabled, retention_days)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), retention_days = VALUES(retention_days)`,
    [req.user.restaurantId, category, input.enabled, input.retentionDays],
  );
  await adminAudit(req, "retention.policy_updated", "retention_policy", null, {
    category, enabled: input.enabled, retentionDays: input.retentionDays,
  });
  const [lastRun] = await pool.execute("SELECT started_at FROM retention_job_runs ORDER BY started_at DESC LIMIT 1");
  const preview = await retentionPreview(req.user.restaurantId, category, input.retentionDays, nextRetentionRunAt(lastRun[0]));
  res.json({ category, enabled: input.enabled, retentionDays: input.retentionDays, preview });
}));

app.get("/api/admin/retention/billing-archive", adminAuth, requireRole("restaurant_admin"), asyncRoute(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(50).default(20).parse(req.query.limit);
  const [rows] = await pool.execute(
    `SELECT id, source_bill_id, retention_days, bill_snapshot, payments_snapshot,
            orders_snapshot, archived_at
     FROM billing_retention_archive WHERE restaurant_id = ?
     ORDER BY archived_at DESC LIMIT ?`,
    [req.user.restaurantId, limit],
  );
  res.json(rows.map((row) => ({
    ...row,
    bill_snapshot: jsonValue(row.bill_snapshot, {}),
    payments_snapshot: jsonValue(row.payments_snapshot, []),
    orders_snapshot: jsonValue(row.orders_snapshot, []),
  })));
}));

app.get("/api/admin/staff", adminAuth, requireRole("restaurant_admin"), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    "SELECT id, name, email, role, active, created_at FROM users WHERE restaurant_id = ? AND role = 'staff' ORDER BY name",
    [req.user.restaurantId],
  );
  res.json(rows);
}));

app.post("/api/admin/staff", adminAuth, requireRole("restaurant_admin"), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(190),
    password: z.string().min(10).max(100),
  }).strict().parse(req.body);
  const userId = id();
  const hash = await bcrypt.hash(input.password, 12);
  await pool.execute(
    "INSERT INTO users (id, restaurant_id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?, 'staff')",
    [userId, req.user.restaurantId, input.name, input.email.toLowerCase(), hash],
  );
  await adminAudit(req, "staff.created", "user", userId, { role: "staff" });
  res.status(201).json({ id: userId, name: input.name, email: input.email.toLowerCase(), role: "staff", active: 1 });
}));

app.patch("/api/admin/staff/:userId", adminAuth, requireRole("restaurant_admin"), asyncRoute(async (req, res) => {
  const { active } = z.object({ active: z.boolean() }).strict().parse(req.body);
  const updated = await inTransaction(async (connection) => {
    const [users] = await connection.execute("SELECT id, active, role FROM users WHERE id = ? AND restaurant_id = ? FOR UPDATE", [req.params.userId, req.user.restaurantId]);
    if (!users.length || users[0].role !== "staff") throw fail(404, "Staff account not found.");
    await connection.execute("UPDATE users SET active = ? WHERE id = ? AND restaurant_id = ? AND role = 'staff'", [active, req.params.userId, req.user.restaurantId]);
    await adminAudit(req, "staff.updated", "user", req.params.userId, { active }, connection);
    return { active };
  });
  if (!updated.active) {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.userId === req.params.userId) socket.disconnect(true);
    }
  }
  res.json({ id: req.params.userId, active: updated.active, role: "staff" });
}));

/* ------------------------------------------------------------------
   Reservations: availability, guest booking and staff management.
   Capacity comes from the restaurant's active tables and its
   seatsPerTable setting, so slots are never oversold.
   ------------------------------------------------------------------ */
const reservationSlotTimes = (() => {
  const slots = [];
  for (let minutes = 12 * 60; minutes <= 21 * 60 + 30; minutes += 30) {
    slots.push(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  }
  return slots;
})();
const reservationStatuses = ["pending", "confirmed", "seated", "cancelled", "declined"];
const reservationTransitions = {
  pending: ["confirmed", "declined", "cancelled"],
  confirmed: ["seated", "cancelled", "declined"],
  seated: ["cancelled"],
  cancelled: [],
  declined: [],
};

function reservationReference() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let index = 0; index < 6; index += 1) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `EM-${code}`;
}

async function reservationCapacity(connection, restaurantId) {
  const [tables] = await connection.execute(
    "SELECT COUNT(*) AS total FROM restaurant_tables WHERE restaurant_id = ? AND active = TRUE",
    [restaurantId],
  );
  const [rows] = await connection.execute("SELECT settings FROM restaurants WHERE id = ?", [restaurantId]);
  const settings = jsonValue(rows[0]?.settings, {});
  const seatsPerTable = Math.min(30, Math.max(1, Number(settings.seatsPerTable) || 4));
  const tableCount = Number(tables[0]?.total || 0);
  return { tableCount, seatsPerTable, seats: tableCount * seatsPerTable };
}

async function slotAvailability(connection, restaurantId, date) {
  const capacity = await reservationCapacity(connection, restaurantId);
  const [booked] = await connection.execute(
    `SELECT TIME_FORMAT(reservation_time, '%H:%i') AS slot_time, COALESCE(SUM(party_size), 0) AS seats
     FROM reservations
     WHERE restaurant_id = ? AND reservation_date = ? AND status IN ('pending','confirmed','seated')
     GROUP BY reservation_time`,
    [restaurantId, date],
  );
  const bookedBySlot = new Map(booked.map((row) => [row.slot_time, Number(row.seats)]));
  return {
    seats: capacity.seats,
    tableCount: capacity.tableCount,
    seatsPerTable: capacity.seatsPerTable,
    slots: reservationSlotTimes.map((time) => {
      const reserved = bookedBySlot.get(time) || 0;
      const remaining = Math.max(0, capacity.seats - reserved);
      return { time, reserved, remaining, available: remaining > 0 && capacity.seats > 0 };
    }),
  };
}

app.get("/api/public/restaurants", asyncRoute(async (_req, res) => {
  const [rows] = await pool.execute(
    `SELECT r.id, r.name, r.slug, r.phone, r.address, r.currency, r.settings,
            (SELECT COUNT(*) FROM restaurant_tables t WHERE t.restaurant_id = r.id AND t.active = TRUE) AS table_count
     FROM restaurants r WHERE r.active = TRUE ORDER BY r.name`,
  );
  res.set("Cache-Control", "public, max-age=60");
  res.json(rows.map((row) => {
    const settings = jsonValue(row.settings, {});
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      phone: row.phone,
      address: row.address,
      currency: row.currency,
      tableCount: Number(row.table_count),
      seatsPerTable: Number(settings.seatsPerTable) || 4,
      openingHours: settings.openingHours || "Daily, 12:00 – 22:00",
    };
  }));
}));

app.get("/api/public/reservations/availability", asyncRoute(async (req, res) => {
  const query = z.object({
    restaurantId: z.string().uuid(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }).parse(req.query);
  const [restaurants] = await pool.execute("SELECT id FROM restaurants WHERE id = ? AND active = TRUE", [query.restaurantId]);
  if (!restaurants.length) throw fail(404, "That restaurant is not taking reservations right now.");
  res.json({ date: query.date, ...(await slotAvailability(pool, query.restaurantId, query.date)) });
}));

app.post("/api/public/reservations", customerActionLimiter, asyncRoute(async (req, res) => {
  const input = z.object({
    restaurantId: z.string().uuid(),
    name: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(6).max(40).regex(/^[0-9+()\-\s]+$/, "Enter a valid phone number."),
    email: z.string().trim().email().max(190).optional().or(z.literal("")),
    partySize: z.coerce.number().int().min(1).max(20),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    notes: z.string().trim().max(500).optional().default(""),
  }).parse(req.body);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const requested = new Date(`${input.date}T00:00:00`);
  if (Number.isNaN(requested.getTime())) throw fail(400, "Choose a valid reservation date.");
  if (requested < today) throw fail(400, "Reservation dates cannot be in the past.");
  if (requested.getTime() - today.getTime() > 90 * 24 * 60 * 60 * 1000) throw fail(400, "Reservations can be booked up to 90 days ahead.");
  if (!reservationSlotTimes.includes(input.time)) throw fail(400, "Choose one of the available reservation times.");
  const result = await inTransaction(async (connection) => {
    const [restaurants] = await connection.execute(
      "SELECT id FROM restaurants WHERE id = ? AND active = TRUE FOR UPDATE",
      [input.restaurantId],
    );
    if (!restaurants.length) throw fail(404, "That restaurant is not taking reservations right now.");
    const availability = await slotAvailability(connection, input.restaurantId, input.date);
    const slot = availability.slots.find((entry) => entry.time === input.time);
    if (!slot || slot.remaining < input.partySize) {
      throw fail(409, "That time no longer has room for your table. Please choose another time or date.");
    }
    const reservationId = id();
    const reference = reservationReference();
    await connection.execute(
      `INSERT INTO reservations (id, restaurant_id, reference, customer_name, customer_phone, customer_email,
        party_size, reservation_date, reservation_time, notes, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'online')`,
      [reservationId, input.restaurantId, reference, input.name, input.phone, input.email || null,
        input.partySize, input.date, `${input.time}:00`, input.notes || null],
    );
    const notification = await createRestaurantNotification(connection, input.restaurantId, "reservation", reservationId, {
      reference,
      customerName: input.name,
      phone: input.phone,
      partySize: input.partySize,
      date: input.date,
      time: input.time,
      notes: input.notes || null,
    });
    const [rows] = await connection.execute(
      `SELECT id, reference, customer_name, customer_phone, customer_email, party_size,
              DATE_FORMAT(reservation_date, '%Y-%m-%d') AS reservation_date,
              TIME_FORMAT(reservation_time, '%H:%i') AS reservation_time, notes, status, source, created_at
       FROM reservations WHERE id = ?`,
      [reservationId],
    );
    return { reservation: rows[0], notification: notification.created ? notification.record : null };
  });
  emitRestaurant(input.restaurantId, "reservation:new", result.reservation);
  if (result.notification) emitRestaurant(input.restaurantId, "notification:new", result.notification);
  res.status(201).json(result.reservation);
}));

app.get("/api/public/reservations/:reference", asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT r.reference, r.customer_name, r.party_size,
            DATE_FORMAT(r.reservation_date, '%Y-%m-%d') AS reservation_date,
            TIME_FORMAT(r.reservation_time, '%H:%i') AS reservation_time,
            r.status, r.notes, rs.name AS restaurant_name, rs.phone AS restaurant_phone, rs.address AS restaurant_address
     FROM reservations r JOIN restaurants rs ON rs.id = r.restaurant_id
     WHERE r.reference = ?`,
    [String(req.params.reference || "").trim().toUpperCase()],
  );
  if (!rows.length) throw fail(404, "We couldn’t find a reservation with that reference.");
  res.json(rows[0]);
}));

app.get("/api/admin/reservations", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const query = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    status: z.string().trim().max(20).optional(),
    search: z.string().trim().max(120).optional(),
  }).parse(req.query);
  const conditions = ["r.restaurant_id = ?"];
  const values = [req.user.restaurantId];
  if (query.date) { conditions.push("r.reservation_date = ?"); values.push(query.date); }
  else { conditions.push("r.reservation_date >= CURRENT_DATE"); }
  if (query.status && reservationStatuses.includes(query.status)) { conditions.push("r.status = ?"); values.push(query.status); }
  if (query.search) {
    conditions.push("(r.customer_name LIKE ? OR r.customer_phone LIKE ? OR r.reference LIKE ?)");
    values.push(`%${query.search}%`, `%${query.search}%`, `%${query.search}%`);
  }
  const [rows] = await pool.execute(
    `SELECT r.id, r.reference, r.customer_name, r.customer_phone, r.customer_email, r.party_size,
            DATE_FORMAT(r.reservation_date, '%Y-%m-%d') AS reservation_date,
            TIME_FORMAT(r.reservation_time, '%H:%i') AS reservation_time,
            r.notes, r.status, r.source, r.table_id, t.table_number, r.created_at, r.updated_at
     FROM reservations r
     LEFT JOIN restaurant_tables t ON t.id = r.table_id AND t.restaurant_id = r.restaurant_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY r.reservation_date, r.reservation_time, r.created_at LIMIT 300`,
    values,
  );
  res.json(rows);
}));

app.get("/api/admin/reservations/availability", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date);
  res.json({ date, ...(await slotAvailability(pool, req.user.restaurantId, date)) });
}));

app.post("/api/admin/reservations", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(6).max(40),
    email: z.string().trim().email().max(190).optional().or(z.literal("")),
    partySize: z.coerce.number().int().min(1).max(20),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    notes: z.string().trim().max(500).optional().default(""),
    tableId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  if (!reservationSlotTimes.includes(input.time)) throw fail(400, "Choose one of the available reservation times.");
  const reservation = await inTransaction(async (connection) => {
    const availability = await slotAvailability(connection, req.user.restaurantId, input.date);
    const slot = availability.slots.find((entry) => entry.time === input.time);
    if (!slot || slot.remaining < input.partySize) throw fail(409, "That time is fully booked for that party size.");
    const reservationId = id();
    const reference = reservationReference();
    await connection.execute(
      `INSERT INTO reservations (id, restaurant_id, table_id, reference, customer_name, customer_phone, customer_email,
        party_size, reservation_date, reservation_time, notes, status, source, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 'staff', ?)`,
      [reservationId, req.user.restaurantId, input.tableId || null, reference, input.name, input.phone,
        input.email || null, input.partySize, input.date, `${input.time}:00`, input.notes || null, req.user.userId],
    );
    await adminAudit(req, "reservation.created", "reservation", reservationId, { date: input.date, time: input.time }, connection);
    const [rows] = await connection.execute(
      `SELECT r.id, r.reference, r.customer_name, r.customer_phone, r.customer_email, r.party_size,
              DATE_FORMAT(r.reservation_date, '%Y-%m-%d') AS reservation_date,
              TIME_FORMAT(r.reservation_time, '%H:%i') AS reservation_time, r.notes, r.status, r.source,
              r.table_id, t.table_number, r.created_at
       FROM reservations r LEFT JOIN restaurant_tables t ON t.id = r.table_id AND t.restaurant_id = r.restaurant_id
       WHERE r.id = ?`,
      [reservationId],
    );
    return rows[0];
  });
  emitRestaurant(req.user.restaurantId, "reservation:update", reservation);
  res.status(201).json(reservation);
}));

app.get("/api/admin/reservations/:reservationId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT r.id, r.reference, r.customer_name, r.customer_phone, r.customer_email, r.party_size,
            DATE_FORMAT(r.reservation_date, '%Y-%m-%d') AS reservation_date,
            TIME_FORMAT(r.reservation_time, '%H:%i') AS reservation_time,
            r.notes, r.status, r.source, r.table_id, t.table_number, r.created_at, r.updated_at
     FROM reservations r
     LEFT JOIN restaurant_tables t ON t.id = r.table_id AND t.restaurant_id = r.restaurant_id
     WHERE r.id = ? AND r.restaurant_id = ?`,
    [req.params.reservationId, req.user.restaurantId],
  );
  if (!rows.length) throw fail(404, "Reservation not found.");
  res.json(rows[0]);
}));

app.patch("/api/admin/reservations/:reservationId", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const input = z.object({
    status: z.string().trim().max(20).optional(),
    tableId: z.string().uuid().nullable().optional(),
    notes: z.string().trim().max(500).optional(),
  }).parse(req.body || {});
  const updated = await inTransaction(async (connection) => {
    const [rows] = await connection.execute(
      "SELECT id, status, reference FROM reservations WHERE id = ? AND restaurant_id = ? FOR UPDATE",
      [req.params.reservationId, req.user.restaurantId],
    );
    if (!rows.length) throw fail(404, "Reservation not found.");
    const reservation = rows[0];
    let nextStatus = reservation.status;
    if (input.status) {
      if (!reservationStatuses.includes(input.status)) throw fail(400, "That reservation status is not supported.");
      if (input.status !== reservation.status && !reservationTransitions[reservation.status].includes(input.status)) {
        throw fail(409, `A reservation cannot move from ${reservation.status} to ${input.status}.`);
      }
      nextStatus = input.status;
    }
    if (input.tableId) {
      const [tables] = await connection.execute(
        "SELECT id FROM restaurant_tables WHERE id = ? AND restaurant_id = ? AND active = TRUE",
        [input.tableId, req.user.restaurantId],
      );
      if (!tables.length) throw fail(404, "That table is not available.");
    }
    const setClauses = ["status = ?"];
    const setValues = [nextStatus];
    if (input.tableId !== undefined) { setClauses.push("table_id = ?"); setValues.push(input.tableId || null); }
    if (input.notes !== undefined) { setClauses.push("notes = ?"); setValues.push(input.notes || null); }
    await connection.execute(
      `UPDATE reservations SET ${setClauses.join(", ")} WHERE id = ? AND restaurant_id = ?`,
      [...setValues, reservation.id, req.user.restaurantId],
    );
    await adminAudit(req, "reservation.updated", "reservation", reservation.id, { from: reservation.status, to: nextStatus }, connection);
    const [updatedRows] = await connection.execute(
      `SELECT r.id, r.reference, r.customer_name, r.customer_phone, r.customer_email, r.party_size,
              DATE_FORMAT(r.reservation_date, '%Y-%m-%d') AS reservation_date,
              TIME_FORMAT(r.reservation_time, '%H:%i') AS reservation_time, r.notes, r.status, r.source,
              r.table_id, t.table_number, r.created_at, r.updated_at
       FROM reservations r LEFT JOIN restaurant_tables t ON t.id = r.table_id AND t.restaurant_id = r.restaurant_id
       WHERE r.id = ?`,
      [reservation.id],
    );
    return updatedRows[0];
  });
  emitRestaurant(req.user.restaurantId, "reservation:update", updated);
  res.json(updated);
}));

app.get("/api/admin/customers", adminAuth, requireRole("staff"), asyncRoute(async (req, res) => {
  const search = z.string().trim().max(120).optional().parse(req.query.search);
  const guestConditions = ["ds.restaurant_id = ?"];
  const guestValues = [req.user.restaurantId];
  if (search) {
    guestConditions.push("(rv.customer_name LIKE ? OR t.table_number LIKE ?)");
    guestValues.push(`%${search}%`, `%${search}%`);
  }
  const [guests] = await pool.execute(
    `SELECT ds.id, MAX(rv.customer_name) AS customer_name, MAX(rv.anonymous) AS anonymous,
            COUNT(DISTINCT o.id) AS order_count,
            COALESCE(SUM(IF(o.status <> 'cancelled', o.total, 0)), 0) AS spend,
            MAX(t.table_number) AS table_number, ds.started_at, ds.status,
            EXISTS(SELECT 1 FROM bill_requests b WHERE b.dining_session_id = ds.id AND b.restaurant_id = ds.restaurant_id) AS has_bill
     FROM dining_sessions ds
     JOIN restaurant_tables t ON t.id = ds.table_id AND t.restaurant_id = ds.restaurant_id
     LEFT JOIN reviews rv ON rv.dining_session_id = ds.id AND rv.restaurant_id = ds.restaurant_id
     LEFT JOIN orders o ON o.dining_session_id = ds.id AND o.restaurant_id = ds.restaurant_id AND o.deleted_at IS NULL
     WHERE ${guestConditions.join(" AND ")}
     GROUP BY ds.id, ds.started_at, ds.status
     ORDER BY ds.started_at DESC LIMIT 100`,
    guestValues,
  );
  const reservationConditions = ["restaurant_id = ?"];
  const reservationValues = [req.user.restaurantId];
  if (search) {
    reservationConditions.push("(customer_name LIKE ? OR customer_phone LIKE ?)");
    reservationValues.push(`%${search}%`, `%${search}%`);
  }
  const [reservationGuests] = await pool.execute(
    `SELECT customer_phone, MAX(customer_name) AS customer_name, MAX(customer_email) AS customer_email,
            COUNT(*) AS reservation_count, COALESCE(SUM(party_size), 0) AS guest_count,
            MAX(CONCAT(DATE_FORMAT(reservation_date, '%Y-%m-%d'), ' ', TIME_FORMAT(reservation_time, '%H:%i'))) AS last_reservation,
            SUM(status IN ('pending','confirmed','seated')) AS active_count
     FROM reservations WHERE ${reservationConditions.join(" AND ")}
     GROUP BY customer_phone ORDER BY last_reservation DESC LIMIT 100`,
    reservationValues,
  );
  const [totals] = await pool.execute(
    `SELECT (SELECT COUNT(*) FROM dining_sessions WHERE restaurant_id = ?) AS visits,
            (SELECT COUNT(DISTINCT customer_phone) FROM reservations WHERE restaurant_id = ?) AS reserved_guests`,
    [req.user.restaurantId, req.user.restaurantId],
  );
  res.json({ guests, reservationGuests, totals: totals[0] });
}));

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

// The React build lives in the sibling frontend/ folder, not in this one.
const distDir = path.resolve(__dirname, "..", "..", "frontend", "dist");
const indexFile = path.join(distDir, "index.html");
// Serve the built app whenever dist/ exists, not only when NODE_ENV is set, so
// a host that forgets NODE_ENV=production still gets a working website.
if (fs.existsSync(indexFile)) {
  app.use(express.static(distDir, {
    index: false,
    maxAge: production ? "7d" : 0,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (filePath.endsWith("index.html") || filePath.endsWith("service-worker.js") || filePath.endsWith("manifest.webmanifest")) {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  }));
  // Client-side routes (/admin, /reserve, QR links) must return the app shell.
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD")) return next();
    res.setHeader("Cache-Control", "no-cache");
    return res.sendFile(indexFile, (error) => (error ? next(error) : undefined));
  });
}

app.use((req, _res, next) => next(fail(404, `Route not found: ${req.method} ${req.path}`)));
app.use((error, _req, res, _next) => {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: "Please check the information you entered.", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) });
  }
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE" ? "Images must be 5 MB or smaller." : "Choose one supported image file.";
    return res.status(400).json({ error: message });
  }
  if (["ECONNREFUSED", "ER_ACCESS_DENIED_ERROR", "ER_BAD_DB_ERROR", "PROTOCOL_CONNECTION_LOST", "ETIMEDOUT"].includes(error.code)) {
    console.error("Database request failed:", error);
    return res.status(503).json({ error: "The restaurant database is unavailable. Start MySQL, apply server/schema.sql, and check the DATABASE_* values in .env." });
  }
  if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "That value is already in use. Choose a different one." });
  if (error.code === "ER_ROW_IS_REFERENCED_2") return res.status(409).json({ error: "This record is still in use and cannot be deleted." });
  const status = error.status || 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status >= 500 ? "The server could not complete this request. Please try again." : error.message });
});

const port = Number(process.env.PORT) || 3001;
const retentionTimer = setInterval(() => {
  runRetentionCleanup().catch((error) => console.error("Scheduled retention cleanup failed:", error));
}, retentionIntervalMs);
retentionTimer.unref();
httpServer.listen(port, () => {
  console.log(`E-Meza server listening on port ${port} (${production ? "production" : "development"})`);
  console.log(`  Allowed web origins: ${webOrigins.join(", ")}`);
  console.log(`  Static app: ${fs.existsSync(indexFile) ? distDir : "API only — run npm run build first"}`);
  console.log(`  Uploads: ${uploadDir}`);
  console.log(`  Session secret: ${process.env.JWT_SECRET ? "from JWT_SECRET" : "ephemeral development key"}`);
  runRetentionCleanup().catch((error) => console.error("Startup retention cleanup failed:", error));
});

// Graceful shutdown: Render (and other hosts) send SIGTERM before a restart or
// deploy. Stop taking new connections, let Socket.IO finish, close the
// database pool, then exit. A hard 10-second limit prevents a hung exit.
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received; closing the server`);
  const forceExit = setTimeout(() => {
    console.error("Forced exit after 10 seconds");
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  const finish = () => {
    pool.end().catch(() => {}).finally(() => process.exit(0));
  };
  try {
    io.close(finish);
  } catch {
    finish();
  }
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Log unexpected failures instead of letting one bad request or timer take the
// whole API down. A fatal uncaught exception still closes the server cleanly.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", error);
  shutdown("uncaughtException");
});
