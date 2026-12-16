import axios from "axios";

// When the web app is hosted separately from the API (for example the static
// Netlify build while the Express/MySQL server runs on another host), set
// VITE_API_BASE_URL to that server's origin, e.g. https://api.example.com.
// Left empty, the app uses same-origin /api, which is how the bundled
// production server (npm start) serves it.
// Both names are accepted: VITE_API_BASE_URL (this project's name) and
// VITE_API_URL (a common spelling). A trailing "/api" is removed because the
// app adds /api itself, so "https://host/api" and "https://host" both work.
export const apiOrigin = (import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || "")
  .trim()
  .replace(/\/+$/, "")
  .replace(/\/api$/i, "");

export const api = axios.create({
  baseURL: apiOrigin ? `${apiOrigin}/api` : "/api",
  timeout: 12000,
  headers: { "Content-Type": "application/json" },
});

api.interceptors.request.use((config) => {
  const isDashboard = config.url?.startsWith("/admin") || config.url?.startsWith("/platform");
  const token = sessionStorage.getItem(isDashboard ? "dd-admin-token" : "dd-customer-token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// When the web build is hosted separately from the API, files such as uploaded
// menu images are stored as paths like /uploads/photo.jpg and must be prefixed
// with the API origin. Same-origin deployments return the path unchanged.
export function assetUrl(url) {
  if (!url) return "";
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (!url.startsWith("/")) return url;
  return `${apiOrigin}${url}`;
}

export function socketFor(token) {
  return import("socket.io-client").then(({ io }) => io(apiOrigin || "/", {
    auth: { token },
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  }));
}

export function getErrorMessage(error) {
  if (!navigator.onLine) return "You’re offline. Reconnect to continue — orders and bill requests are never submitted in the background.";
  // Only a string from our own API may reach the UI: rendering a server payload
  // object (e.g. Vercel's {"error":{"code":"404","message":"…"}}) as a React child
  // throws and blanks the whole page.
  const payload = error?.response?.data;
  const serverMessage = typeof payload?.error === "string" ? payload.error.trim() : "";
  if (serverMessage) return serverMessage;
  if (error?.code === "ECONNABORTED") return "The connection took too long. Check your network and try again.";
  // A static-only or misrouted host answers API calls with its own HTML page or a
  // JSON error object instead of a real API reply. Say so instead of showing a raw
  // HTTP status.
  const respondedWithPage = typeof payload === "string" && payload.trimStart().startsWith("<");
  const hostErrorObject = Boolean(payload) && typeof payload === "object"
    && Boolean(payload.error) && typeof payload.error !== "string";
  if (error?.response?.status === 404 || respondedWithPage || hostErrorObject) {
    return "The E-Meza API is not reachable from this address, so sign-in and data cannot load. The API server and its database need to be running, and this site must point to it.";
  }
  if (error?.response?.status >= 500 || error?.code === "ERR_NETWORK") return "The server is unavailable. Start the API and check that its database is running.";
  if (error?.response?.status) return `The server returned an unexpected response (HTTP ${error.response.status}). Reload the page and try again.`;
  return "The request could not be completed. Reload the page and try again.";
}

export function formatMoney(value, currency = "RWF") {
  const amount = Number(value || 0);
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      maximumFractionDigits: currency === "RWF" ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString("en", { maximumFractionDigits: 2 })}`;
  }
}

export function formatTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

export function formatDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

export function emitUpdate() {
  window.dispatchEvent(new CustomEvent("dd-live-update"));
}
