import { useCallback, useEffect, useMemo, useState } from "react";
import { ChefHat, Clock3, Flame, RefreshCw, Utensils } from "lucide-react";
import { api, getErrorMessage, formatTime } from "../../lib/api.js";
import { EmptyState, LoadingState, SectionTitle } from "../../components/Brand.jsx";

const columns = [
  { status: "pending", label: "New", note: "Waiting to be accepted", next: "confirmed", action: "Accept order" },
  { status: "confirmed", label: "Queued", note: "Accepted, not started", next: "preparing", action: "Start preparing" },
  { status: "preparing", label: "On the pass", note: "Being cooked", next: "ready", action: "Mark ready" },
  { status: "ready", label: "Ready to serve", note: "Waiting for the floor", next: "served", action: "Mark served" },
];

function elapsedLabel(createdAt) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes === 1) return "1 min ago";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min ago`;
}

export function KitchenPage({ refreshKey, notify }) {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get("/admin/orders");
      setOrders(data);
      setError("");
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const active = useMemo(
    () => orders.filter((order) => columns.some((column) => column.status === order.status)),
    [orders],
  );

  const byStatus = useMemo(() => {
    const grouped = {};
    for (const column of columns) grouped[column.status] = active.filter((order) => order.status === column.status);
    return grouped;
  }, [active]);

  const tickets = active.reduce((total, order) => total + order.items.reduce((count, item) => count + item.quantity, 0), 0);

  async function advance(order, status) {
    setBusyId(order.id);
    try {
      await api.patch(`/admin/orders/${order.id}/status`, { status });
      notify(status === "served" ? `${order.order_number} served.` : `${order.order_number} moved to ${status}.`);
      await load();
    } catch (requestError) {
      notify(getErrorMessage(requestError), "error");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-section kds-page" data-tick={tick}>
      <SectionTitle
        eyebrow="KITCHEN DISPLAY"
        title="The pass"
        description="Live kitchen tickets in preparation order. Status changes reach the floor and the guest’s tracker immediately."
      />

      <div className="kds-summary">
        <span><Utensils size={15} /> {active.length} open ticket{active.length === 1 ? "" : "s"}</span>
        <span><Flame size={15} /> {byStatus.preparing.length} on the pass</span>
        <span><Clock3 size={15} /> {tickets} item{tickets === 1 ? "" : "s"} in the kitchen</span>
        <button type="button" className="text-button" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>

      {error && <div className="inline-error" role="alert">{error}</div>}
      {loading && !orders.length && <LoadingState label="Loading kitchen tickets" />}

      {!loading && !active.length && !error && (
        <EmptyState icon={ChefHat} title="Nothing on the pass" description="New orders appear here the moment a guest submits them." />
      )}

      <div className="kds-board">
        {columns.map((column) => (
          <section className={`kds-column kds-${column.status}`} key={column.status}>
            <header>
              <div><h3>{column.label}</h3><small>{column.note}</small></div>
              <span className="kds-count">{byStatus[column.status].length}</span>
            </header>
            <div className="kds-column-body">
              {byStatus[column.status].map((order) => {
                const late = Date.now() - new Date(order.created_at).getTime() > 15 * 60 * 1000 && column.status !== "ready";
                return (
                  <article className={`kds-ticket ${late ? "kds-late" : ""}`} key={order.id}>
                    <div className="kds-ticket-head">
                      <strong>{order.order_number}</strong>
                      <span className="kds-table">Table {order.table_number}</span>
                    </div>
                    <div className="kds-meta">
                      <span><Clock3 size={12} /> {elapsedLabel(order.created_at)}</span>
                      <span>{formatTime(order.created_at)}</span>
                    </div>
                    <ul className="kds-items">
                      {order.items.map((item, index) => (
                        <li key={`${order.id}-${index}`}>
                          <span className="kds-qty">{item.quantity}×</span>
                          <span className="kds-item">
                            <strong>{item.item_name}</strong>
                            {item.customization && <small>{item.customization}</small>}
                            {item.special_instructions && <em>“{item.special_instructions}”</em>}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="button button-dark kds-action"
                      disabled={busyId === order.id}
                      onClick={() => advance(order, column.next)}
                    >
                      {busyId === order.id ? "Updating…" : column.action}
                    </button>
                  </article>
                );
              })}
              {!byStatus[column.status].length && <p className="kds-empty">No tickets.</p>}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
