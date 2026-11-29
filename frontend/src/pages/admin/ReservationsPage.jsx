import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, Clock3, Plus, RefreshCw, Search, Users, X } from "lucide-react";
import { api, formatDate, getErrorMessage } from "../../lib/api.js";
import { EmptyState, LoadingState, SectionTitle } from "../../components/Brand.jsx";

const statusLabels = {
  pending: "Awaiting review",
  confirmed: "Confirmed",
  seated: "Seated",
  cancelled: "Cancelled",
  declined: "Declined",
};

const transitions = {
  pending: [
    ["confirmed", "Confirm", "button-dark"],
    ["declined", "Decline", "button-outline"],
    ["cancelled", "Cancel", "text-button"],
  ],
  confirmed: [
    ["seated", "Seat guests", "button-dark"],
    ["cancelled", "Cancel booking", "text-button"],
  ],
  seated: [["cancelled", "Close reservation", "text-button"]],
  cancelled: [],
  declined: [],
};

function todayValue() {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
}

export function AdminReservationsPage({ refreshKey, notify, notificationTarget, clearNotificationTarget }) {
  const [date, setDate] = useState(todayValue);
  const [upcoming, setUpcoming] = useState(false);
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [reservations, setReservations] = useState([]);
  const [availability, setAvailability] = useState(null);
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "", partySize: 2, date: todayValue(), time: "19:00", notes: "", tableId: "" });
  const [saving, setSaving] = useState(false);
  const [focusedReservation, setFocusedReservation] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = upcoming ? {} : { date };
      if (status !== "all") params.status = status;
      if (search.trim()) params.search = search.trim();
      const [{ data: rows }, { data: slots }, { data: tableRows }] = await Promise.all([
        api.get("/admin/reservations", { params }),
        api.get("/admin/reservations/availability", { params: { date } }),
        api.get("/admin/tables"),
      ]);
      setReservations(rows);
      setAvailability(slots);
      setTables(tableRows.filter((table) => table.active));
      setError("");
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, [date, status, search, upcoming]);

  useEffect(() => { load(); }, [load, refreshKey]);

  // Opening a reservation notification shows that booking even when it falls
  // outside the current day/status filters, then scrolls it into view.
  useEffect(() => {
    if (notificationTarget?.type !== "reservation") return undefined;
    let active = true;
    api.get(`/admin/reservations/${notificationTarget.id}`).then(({ data }) => {
      if (!active) return;
      setFocusedReservation(data);
      setDate(data.reservation_date);
      setUpcoming(false);
      setStatus("all");
      setSearch("");
      clearNotificationTarget();
    }).catch((error) => {
      if (active) notify(getErrorMessage(error), "error");
      clearNotificationTarget();
    });
    return () => { active = false; };
  }, [notificationTarget?.id, notificationTarget?.type, clearNotificationTarget, notify]);

  const visibleReservations = useMemo(() => (
    focusedReservation && !reservations.some((reservation) => reservation.id === focusedReservation.id)
      ? [focusedReservation, ...reservations]
      : reservations
  ), [focusedReservation, reservations]);

  useEffect(() => {
    if (!focusedReservation) return;
    document.querySelector(`[data-reservation-id="${focusedReservation.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusedReservation, visibleReservations.length]);

  const counts = useMemo(() => reservations.reduce((totals, reservation) => {
    totals[reservation.status] = (totals[reservation.status] || 0) + 1;
    totals.guests += Number(reservation.party_size);
    return totals;
  }, { guests: 0 }), [reservations]);

  async function updateReservation(reservation, patch) {
    setBusyId(reservation.id);
    try {
      await api.patch(`/admin/reservations/${reservation.id}`, patch);
      notify(patch.status ? `${reservation.reference} · ${statusLabels[patch.status]}.` : "Table assigned.");
      await load();
    } catch (requestError) {
      notify(getErrorMessage(requestError), "error");
    } finally {
      setBusyId("");
    }
  }

  async function createReservation(event) {
    event.preventDefault();
    setSaving(true);
    try {
      await api.post("/admin/reservations", { ...form, partySize: Number(form.partySize), tableId: form.tableId || null });
      notify(`Reservation created for ${form.name}.`);
      setFormOpen(false);
      setForm({ name: "", phone: "", email: "", partySize: 2, date, time: "19:00", notes: "", tableId: "" });
      await load();
    } catch (requestError) {
      notify(getErrorMessage(requestError), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-section reservations-page">
      <SectionTitle
        eyebrow="FRONT OF HOUSE"
        title="Reservations"
        description="Every booking, its table and its status. Availability is calculated from your active tables, so slots cannot be oversold."
      />

      <div className="reservation-toolbar">
        <label className="reservation-field"><span>Date</span><input type="date" value={date} disabled={upcoming} onChange={(event) => setDate(event.target.value)} /></label>
        <button type="button" className={`text-button reservation-range ${upcoming ? "active" : ""}`} onClick={() => setUpcoming((value) => !value)}>
          {upcoming ? "Showing all upcoming" : "Show all upcoming"}
        </button>
        <label className="reservation-field"><span>Status</span>
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">All statuses</option>
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="reservation-field reservation-search"><span>Search</span>
          <span className="reservation-search-input"><Search size={14} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, phone or reference" /></span>
        </label>
        <div className="reservation-toolbar-actions">
          <button type="button" className="icon-button" onClick={load} aria-label="Refresh reservations"><RefreshCw size={16} /></button>
          <button type="button" className="button button-dark button-small" onClick={() => { setFormOpen((open) => !open); setForm((current) => ({ ...current, date })); }}>
            {formOpen ? <X size={14} /> : <Plus size={14} />} {formOpen ? "Close" : "New reservation"}
          </button>
        </div>
      </div>

      <div className="reservation-metrics">
        <span><CalendarDays size={15} /><strong>{reservations.length}</strong> booking{reservations.length === 1 ? "" : "s"}</span>
        <span><Users size={15} /><strong>{counts.guests}</strong> guest{counts.guests === 1 ? "" : "s"}</span>
        <span><Check size={15} /><strong>{(counts.confirmed || 0) + (counts.seated || 0)}</strong> confirmed</span>
        <span><Clock3 size={15} /><strong>{counts.pending || 0}</strong> awaiting review</span>
        {availability && <span className="reservation-capacity">{availability.remaining ?? ""}{availability.seats} seats per slot · {availability.tableCount} tables</span>}
      </div>

      {availability && (
        <div className="reservation-slots" aria-label="Seats left per time slot">
          {availability.slots.filter((slot) => slot.available).map((slot) => (
            <span key={slot.time} className="reservation-slot"><strong>{slot.time}</strong><small>{slot.remaining} left</small></span>
          ))}
        </div>
      )}

      {formOpen && (
        <form className="panel settings-panel reservation-form" onSubmit={createReservation}>
          <div className="panel-heading"><div><span className="eyebrow">STAFF BOOKING</span><h2>Add a reservation</h2></div></div>
          <div className="form-grid-two">
            <label>Guest name<input required minLength={2} maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
            <label>Phone<input required minLength={6} maxLength={40} value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
            <label>Email <span className="optional">Optional</span><input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
            <label>Guests<input type="number" min="1" max="20" required value={form.partySize} onChange={(event) => setForm({ ...form, partySize: event.target.value })} /></label>
            <label>Date<input type="date" required value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label>
            <label>Time<select value={form.time} onChange={(event) => setForm({ ...form, time: event.target.value })}>
              {Array.from({ length: 20 }, (_, index) => {
                const minutes = 12 * 60 + index * 30;
                return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
              }).map((time) => <option key={time} value={time}>{time}</option>)}
            </select></label>
            <label>Table <span className="optional">Optional</span><select value={form.tableId} onChange={(event) => setForm({ ...form, tableId: event.target.value })}>
              <option value="">Assign later</option>
              {tables.map((table) => <option key={table.id} value={table.id}>Table {table.table_number}</option>)}
            </select></label>
            <label>Notes <span className="optional">Optional</span><input maxLength={300} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Allergies, celebration, seating preference" /></label>
          </div>
          <button className="button button-dark" disabled={saving}>{saving ? "Saving…" : "Create reservation"}</button>
        </form>
      )}

      {error && <div className="inline-error" role="alert">{error}</div>}
      {loading && !visibleReservations.length && <LoadingState label="Loading reservations" />}
      {!loading && !visibleReservations.length && !error && (
        <EmptyState icon={CalendarDays} title="No reservations for this day" description="Guest bookings made from the reservation page appear here immediately." />
      )}

      {visibleReservations.length > 0 && (
        <div className="reservation-list">
          {visibleReservations.map((reservation) => (
            <article
              className={`reservation-card ${focusedReservation?.id === reservation.id ? "reservation-card-focused" : ""}`}
              key={reservation.id}
              data-reservation-id={reservation.id}
            >
              <div className="reservation-card-main">
                <div className="reservation-time"><strong>{reservation.reservation_time}</strong><small>{reservation.reservation_date}</small></div>
                <div className="reservation-guest">
                  <strong>{reservation.customer_name}</strong>
                  <small>{reservation.customer_phone}{reservation.customer_email ? ` · ${reservation.customer_email}` : ""}</small>
                  <small>{reservation.party_size} guest{Number(reservation.party_size) === 1 ? "" : "s"} · ref {reservation.reference} · {reservation.source === "staff" ? "added by staff" : "online booking"}</small>
                  {reservation.notes && <em>{reservation.notes}</em>}
                </div>
                <span className={`reservation-status reservation-status-${reservation.status}`}>{statusLabels[reservation.status]}</span>
              </div>
              <div className="reservation-card-actions">
                <label className="reservation-table">
                  <span>Table</span>
                  <select
                    value={reservation.table_id || ""}
                    disabled={busyId === reservation.id}
                    onChange={(event) => updateReservation(reservation, { tableId: event.target.value || null })}
                  >
                    <option value="">Unassigned</option>
                    {tables.map((table) => <option key={table.id} value={table.id}>Table {table.table_number}</option>)}
                  </select>
                </label>
                {transitions[reservation.status].map(([nextStatus, label, variant]) => (
                  <button
                    key={nextStatus}
                    type="button"
                    className={variant === "text-button" ? "text-button" : `button ${variant} button-small`}
                    disabled={busyId === reservation.id}
                    onClick={() => updateReservation(reservation, { status: nextStatus })}
                  >
                    {label}
                  </button>
                ))}
                <span className="reservation-created">Booked {formatDate(reservation.created_at)}</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
