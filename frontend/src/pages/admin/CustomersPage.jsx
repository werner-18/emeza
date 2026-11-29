import { useCallback, useEffect, useState } from "react";
import { CalendarDays, RefreshCw, Search, Users } from "lucide-react";
import { api, formatDate, formatMoney, getErrorMessage } from "../../lib/api.js";
import { EmptyState, LoadingState, SectionTitle } from "../../components/Brand.jsx";

export function CustomersPage({ refreshKey, notify, profile }) {
  const currency = profile?.restaurant?.currency || "RWF";
  const [search, setSearch] = useState("");
  const [data, setData] = useState({ guests: [], reservationGuests: [], totals: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = search.trim() ? { search: search.trim() } : {};
      const { data: payload } = await api.get("/admin/customers", { params });
      setData(payload);
      setError("");
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const { guests, reservationGuests, totals } = data;

  return (
    <div className="page-section customers-page">
      <SectionTitle
        eyebrow="GUEST RELATIONSHIPS"
        title="Customers"
        description="Everyone who has dined or booked with you, built from real visits, orders and reservations."
      />

      <div className="reservation-toolbar">
        <label className="reservation-field reservation-search"><span>Search guests</span>
          <span className="reservation-search-input">
            <Search size={14} />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, phone or table" />
          </span>
        </label>
        <div className="reservation-toolbar-actions">
          <button type="button" className="icon-button" onClick={load} aria-label="Refresh customers"><RefreshCw size={16} /></button>
        </div>
      </div>

      <div className="reservation-metrics">
        <span><Users size={15} /><strong>{totals?.visits ?? 0}</strong> dine-in visits</span>
        <span><CalendarDays size={15} /><strong>{totals?.reserved_guests ?? 0}</strong> reservation guests</span>
        <span><Users size={15} /><strong>{guests.length}</strong> visits shown</span>
        <span><CalendarDays size={15} /><strong>{reservationGuests.length}</strong> booking contacts</span>
      </div>

      {error && <div className="inline-error" role="alert">{error}</div>}
      {loading && !guests.length && !reservationGuests.length && <LoadingState label="Loading customer records" />}

      <div className="customer-grid">
        <section className="panel settings-panel">
          <div className="panel-heading"><div><span className="eyebrow">DINE-IN</span><h2>Table guests</h2></div></div>
          {!loading && !guests.length ? (
            <EmptyState icon={Users} title="No visits recorded" description="Guest sessions appear here after a table QR code is scanned." />
          ) : (
            <div className="customer-table">
              <div className="customer-row customer-row-head"><span>Guest</span><span>Table</span><span>Orders</span><span>Spend</span><span>Visit</span></div>
              {guests.map((guest) => (
                <div className="customer-row" key={guest.id}>
                  <span><strong>{guest.customer_name || "Anonymous guest"}</strong><small>{guest.status === "open" ? "Seated now" : "Closed visit"}{guest.has_bill ? " · bill issued" : ""}</small></span>
                  <span>Table {guest.table_number}</span>
                  <span>{guest.order_count}</span>
                  <span>{formatMoney(guest.spend, currency)}</span>
                  <span>{formatDate(guest.started_at)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel settings-panel">
          <div className="panel-heading"><div><span className="eyebrow">RESERVATIONS</span><h2>Booking contacts</h2></div></div>
          {!loading && !reservationGuests.length ? (
            <EmptyState icon={CalendarDays} title="No reservations yet" description="Guests who book a table online or by phone are listed here." />
          ) : (
            <div className="customer-table">
              <div className="customer-row customer-row-head"><span>Guest</span><span>Phone</span><span>Bookings</span><span>Guests</span><span>Latest</span></div>
              {reservationGuests.map((guest) => (
                <div className="customer-row" key={guest.customer_phone}>
                  <span><strong>{guest.customer_name}</strong><small>{Number(guest.active_count) > 0 ? `${guest.active_count} upcoming` : "No upcoming bookings"}</small></span>
                  <span>{guest.customer_phone}</span>
                  <span>{guest.reservation_count}</span>
                  <span>{guest.guest_count}</span>
                  <span>{guest.last_reservation || "—"}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <p className="customer-note">Guest names come from reviews and reservations. Sessions started from a table QR stay anonymous until the guest chooses to share a name.</p>
      {notify ? null : null}
    </div>
  );
}
