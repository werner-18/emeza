import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarDays, Check, Clock3, MapPin, Phone, Search, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { SiteFooter, SiteNavbar } from "../components/SiteChrome.jsx";
import { api, getErrorMessage } from "../lib/api.js";

function isoDate(date) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
}

const today = isoDate(new Date());
const latest = isoDate(new Date(Date.now() + 60 * 86400000));

export default function ReservationPage({ theme, toggleTheme, notify }) {
  const [restaurants, setRestaurants] = useState([]);
  const [restaurantId, setRestaurantId] = useState("");
  const [date, setDate] = useState(today);
  const [availability, setAvailability] = useState(null);
  const [form, setForm] = useState({ name: "", phone: "", email: "", partySize: 2, time: "", notes: "" });
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(null);
  const [lookup, setLookup] = useState("");
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupError, setLookupError] = useState("");

  const selectedRestaurant = useMemo(
    () => restaurants.find((restaurant) => restaurant.id === restaurantId) || null,
    [restaurants, restaurantId],
  );

  useEffect(() => {
    let live = true;
    api.get("/public/restaurants")
      .then(({ data }) => {
        if (!live) return;
        setRestaurants(data);
        if (data.length) setRestaurantId((current) => current || data[0].id);
      })
      .catch((requestError) => { if (live) setError(getErrorMessage(requestError)); });
    return () => { live = false; };
  }, []);

  const loadAvailability = useCallback(async () => {
    if (!restaurantId || !date) return;
    setLoadingSlots(true);
    try {
      const { data } = await api.get("/public/reservations/availability", { params: { restaurantId, date } });
      setAvailability(data);
      setForm((current) => {
        const stillOpen = data.slots.find((slot) => slot.time === current.time && slot.available && slot.remaining >= Number(current.partySize));
        const firstOpen = data.slots.find((slot) => slot.available && slot.remaining >= Number(current.partySize));
        return { ...current, time: stillOpen ? current.time : firstOpen?.time || "" };
      });
      setError("");
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setLoadingSlots(false);
    }
  }, [restaurantId, date]);

  useEffect(() => { loadAvailability(); }, [loadAvailability]);

  async function submit(event) {
    event.preventDefault();
    if (!form.time) { setError("Choose an available time for your table."); return; }
    setBusy(true);
    try {
      const { data } = await api.post("/public/reservations", {
        restaurantId,
        name: form.name,
        phone: form.phone,
        email: form.email || undefined,
        partySize: Number(form.partySize),
        date,
        time: form.time,
        notes: form.notes,
      });
      setConfirmed({ ...data, restaurant: selectedRestaurant });
      setForm({ name: "", phone: "", email: "", partySize: 2, time: "", notes: "" });
      notify?.(`Table requested for ${data.reservation_date} at ${data.reservation_time}.`);
      loadAvailability();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setBusy(false);
    }
  }

  async function findReservation(event) {
    event.preventDefault();
    setLookupError("");
    try {
      const { data } = await api.get(`/public/reservations/${encodeURIComponent(lookup.trim().toUpperCase())}`);
      setLookupResult(data);
    } catch (requestError) {
      setLookupResult(null);
      setLookupError(getErrorMessage(requestError));
    }
  }

  return (
    <div className="reserve-page">
      <SiteNavbar
        theme={theme}
        toggleTheme={toggleTheme}
        active="reserve"
        links={[
          { id: "home", label: "Home", to: "/" },
          { id: "reserve", label: "Reserve a table", to: "/reserve" },
        ]}
        action={<Link className="button button-outline button-small" to="/admin" aria-label="Restaurant sign in">Restaurant sign in <ArrowRight size={14} /></Link>}
      />

      <main className="reserve-main" id="main-content">
        <section className="reserve-intro">
          <span className="eyebrow"><span className="eyebrow-dot" /> TABLE RESERVATIONS</span>
          <h1>Save your table<br />before you arrive.</h1>
          <p>Choose a restaurant, date and time. Your request goes straight to the front desk, and availability is calculated from the tables they actually have.</p>
          <div className="reserve-points">
            <span><Check size={14} /> Live seat availability</span>
            <span><Check size={14} /> Confirmation reference</span>
            <span><Check size={14} /> Manage or cancel with staff</span>
          </div>
          {selectedRestaurant && (
            <div className="reserve-contact">
              <span><MapPin size={15} /> {selectedRestaurant.address || "Address on request"}</span>
              {selectedRestaurant.phone && <span><Phone size={15} /> {selectedRestaurant.phone}</span>}
              <span><Clock3 size={15} /> {selectedRestaurant.openingHours}</span>
            </div>
          )}
        </section>

        {confirmed ? (
          <section className="panel reserve-confirmation">
            <span className="reserve-confirmation-mark"><Check size={22} /></span>
            <h2>Reservation requested</h2>
            <p>We’ve sent your booking to {confirmed.restaurant?.name || "the restaurant"}. Keep this reference — the team may confirm or adjust it.</p>
            <div className="reserve-reference">{confirmed.reference}</div>
            <dl className="reserve-summary">
              <div><dt>Date</dt><dd>{confirmed.reservation_date}</dd></div>
              <div><dt>Time</dt><dd>{confirmed.reservation_time}</dd></div>
              <div><dt>Guests</dt><dd>{confirmed.party_size}</dd></div>
              <div><dt>Status</dt><dd>{confirmed.status === "pending" ? "Awaiting confirmation" : "Confirmed"}</dd></div>
            </dl>
            <div className="modal-actions">
              <button type="button" className="button button-outline" onClick={() => setConfirmed(null)}>Book another table</button>
              <Link className="button button-dark" to="/">Back to E-Meza <ArrowRight size={15} /></Link>
            </div>
          </section>
        ) : (
          <form className="panel reserve-form" onSubmit={submit}>
            <div className="panel-heading"><div><span className="eyebrow">BOOK A TABLE</span><h2>Reservation details</h2></div></div>

            <div className="form-grid-two">
              <label>Restaurant<select value={restaurantId} onChange={(event) => setRestaurantId(event.target.value)} required>
                {restaurants.map((restaurant) => <option key={restaurant.id} value={restaurant.id}>{restaurant.name}</option>)}
              </select></label>
              <label>Guests<input type="number" min="1" max="20" required value={form.partySize} onChange={(event) => setForm({ ...form, partySize: event.target.value })} /></label>
              <label>Date<input type="date" min={today} max={latest} required value={date} onChange={(event) => setDate(event.target.value)} /></label>
              <label>Your name<input required minLength={2} maxLength={120} autoComplete="name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
              <label>Phone<input required minLength={6} maxLength={40} autoComplete="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+250 …" /></label>
              <label>Email <span className="optional">Optional</span><input type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
            </div>

            <fieldset className="reserve-slots">
              <legend><Clock3 size={14} /> Available times {availability ? <small>· {availability.seats} seats per slot</small> : null}</legend>
              {loadingSlots && <p className="reserve-slot-note">Checking availability…</p>}
              {!loadingSlots && availability && !availability.slots.some((slot) => slot.available) && (
                <p className="reserve-slot-note">Fully booked for this date — try another day or call the restaurant.</p>
              )}
              <div className="reserve-slot-grid">
                {availability?.slots.map((slot) => {
                  const fits = slot.available && slot.remaining >= Number(form.partySize);
                  return (
                    <button
                      key={slot.time}
                      type="button"
                      className={`reserve-slot ${form.time === slot.time ? "selected" : ""}`}
                      disabled={!fits}
                      onClick={() => setForm({ ...form, time: slot.time })}
                      title={fits ? `${slot.remaining} seats left` : "Not enough seats for this party"}
                    >
                      <strong>{slot.time}</strong>
                      <small>{slot.available ? `${slot.remaining} left` : "Full"}</small>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <label className="reserve-notes">Special requests <span className="optional">Optional</span>
              <textarea rows={3} maxLength={500} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Allergies, celebrations, seating preference…" />
            </label>

            {error && <div className="inline-error" role="alert">{error}</div>}

            <button className="button button-dark" disabled={busy || !form.time}>
              {busy ? "Sending request…" : <>Request this table <ArrowRight size={15} /></>}
            </button>
            <p className="reserve-disclaimer"><Users size={13} /> Reservations are free. No card or payment details are collected anywhere in E-Meza.</p>
          </form>
        )}

        <section className="panel reserve-lookup">
          <div className="panel-heading"><div><span className="eyebrow">ALREADY BOOKED?</span><h2>Check your reservation</h2></div></div>
          <form className="reserve-lookup-form" onSubmit={findReservation}>
            <input value={lookup} onChange={(event) => setLookup(event.target.value)} placeholder="Reference, e.g. EM-4KJ2P9" aria-label="Reservation reference" />
            <button className="button button-outline" type="submit"><Search size={15} /> Find booking</button>
          </form>
          {lookupError && <div className="inline-error" role="alert">{lookupError}</div>}
          {lookupResult && (
            <div className="reserve-lookup-result">
              <div><CalendarDays size={15} /><strong>{lookupResult.reservation_date} · {lookupResult.reservation_time}</strong><span>{lookupResult.party_size} guest{Number(lookupResult.party_size) === 1 ? "" : "s"} · {lookupResult.restaurant_name}</span></div>
              <span className={`reservation-status reservation-status-${lookupResult.status}`}>{lookupResult.status}</span>
            </div>
          )}
        </section>
      </main>

      <SiteFooter
        tagline="Reserve the table. We’ll take care of the rest."
        columns={[
          { title: "Guests", links: [{ label: "Reserve a table", to: "/reserve" }, { label: "Scan a table QR", to: "/" }] },
          { title: "Restaurant", links: [{ label: "Staff sign in", to: "/admin" }] },
        ]}
      />
    </div>
  );
}
