import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowDown, ArrowLeft, ArrowRight, Bell, Check, CheckCircle2, ChefHat, ChevronDown, Clock3,
  CreditCard, Flame, Heart, Info, Leaf, Minus, Moon, Plus, Search, Share2, ShoppingBag, Sparkles, Star,
  Sun, Utensils, WifiOff, X,
} from "lucide-react";
import { Brand } from "../components/Brand.jsx";
import { SiteFooter, SiteNavbar } from "../components/SiteChrome.jsx";
import { api, assetUrl, emitUpdate, formatDate, formatMoney, formatTime, getErrorMessage, socketFor } from "../lib/api.js";

const emptySummary = { sessionStatus: "open", orders: [], bill: null, review: null, allowReviewUpdates: false };

export default function CustomerPage({ notify, theme, toggleTheme }) {
  const [searchParams] = useSearchParams();
  const qrId = searchParams.get("qr");
  const [session, setSession] = useState(null);
  const [menu, setMenu] = useState(null);
  const [orders, setOrders] = useState([]);
  const [summary, setSummary] = useState(emptySummary);
  const [bill, setBill] = useState(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState("");
  const [offline, setOffline] = useState(!navigator.onLine);
  const [view, setView] = useState("menu");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [cart, setCart] = useState([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [customItem, setCustomItem] = useState(null);
  const [selectedCustomizations, setSelectedCustomizations] = useState([]);
  const [customInstructions, setCustomInstructions] = useState("");
  const [assistanceOpen, setAssistanceOpen] = useState(false);
  const [assistanceType, setAssistanceType] = useState("assistance");
  const [assistanceNote, setAssistanceNote] = useState("");
  const [billDialogOpen, setBillDialogOpen] = useState(false);
  const [selectedTipPercent, setSelectedTipPercent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [reviewForm, setReviewForm] = useState(null);
  const [reviewSubmitted, setReviewSubmitted] = useState(false);

  const currency = menu?.restaurant?.currency || session?.restaurant?.currency || "RWF";
  const sessionId = session?.session?.id || session?.id || "";
  const [cartPulse, setCartPulse] = useState(0);
  const activeOrders = orders.filter((order) => order.status !== "cancelled");
  const activeBill = summary.bill || bill;
  const canStartAnotherOrder = summary.sessionStatus === "completed" && activeBill?.status === "paid";
  const subtotal = cart.reduce((sum, line) => sum + Number(line.item.price) * line.quantity, 0);
  const settings = menu?.restaurant?.settings || {};
  const tipOptions = Array.isArray(settings.tipOptions) ? settings.tipOptions.map(Number).filter((value) => Number.isInteger(value) && value > 0) : [5, 10, 15];
  const taxAmount = Math.round(subtotal * (Number(settings.taxPercent) || 0)) / 100;
  const serviceAmount = Math.round(subtotal * (Number(settings.serviceChargePercent) || 0)) / 100;
  const total = subtotal + taxAmount + serviceAmount;
  const billSubtotalCents = activeOrders.reduce((sum, order) => sum + Math.round(Number(order.subtotal || 0) * 100), 0);
  const billTaxCents = activeOrders.reduce((sum, order) => sum + Math.round(Number(order.tax_amount || 0) * 100), 0);
  const billServiceCents = activeOrders.reduce((sum, order) => sum + Math.round(Number(order.service_charge || 0) * 100), 0);
  const billTipCents = Math.round(billSubtotalCents * selectedTipPercent / 100);
  const billEstimateCents = billSubtotalCents + billTaxCents + billServiceCents + billTipCents;
  const billAlreadyRequested = Boolean(summary.bill || bill);
  const canOrder = summary.sessionStatus === "open" && !billAlreadyRequested;

  const refresh = useCallback(async (token = sessionStorage.getItem("dd-customer-token"), cacheSessionId = sessionId) => {
    if (!token) return;
    try {
      const [menuResponse, orderResponse, billResponse, summaryResponse] = await Promise.all([
        api.get("/customer/menu"), api.get("/customer/orders"), api.get("/customer/bill"), api.get("/customer/summary"),
      ]);
      setMenu(menuResponse.data);
      setOrders(orderResponse.data);
      setBill(billResponse.data);
      setSummary(summaryResponse.data);
      localStorage.setItem(`dd-menu:${menuResponse.data.restaurant.id}`, JSON.stringify(menuResponse.data));
      if (cacheSessionId) sessionStorage.setItem(`dd-customer-cache:${cacheSessionId}`, JSON.stringify({
        orders: orderResponse.data, bill: billResponse.data, summary: summaryResponse.data,
      }));
      setPageError("");
      return { sessionStatus: summaryResponse.data.sessionStatus, bill: billResponse.data };
    } catch (error) {
      if (error.response?.status === 401) {
        setPageError(getErrorMessage(error));
        return false;
      }
      if (!navigator.onLine) {
        let savedSession = null;
        try { savedSession = JSON.parse(sessionStorage.getItem("dd-customer-session") || "null"); } catch { savedSession = null; }
        const restaurantId = session?.restaurant?.id || savedSession?.restaurant?.id;
        const savedSessionId = cacheSessionId || savedSession?.session?.id || savedSession?.id;
        const storedMenu = restaurantId && localStorage.getItem(`dd-menu:${restaurantId}`);
        const savedData = savedSessionId && sessionStorage.getItem(`dd-customer-cache:${savedSessionId}`);
        if (storedMenu) setMenu(JSON.parse(storedMenu));
        if (savedData) {
          const cached = JSON.parse(savedData);
          setOrders(cached.orders || []);
          setBill(cached.bill || null);
          setSummary(cached.summary || emptySummary);
        }
        setPageError("");
      } else {
        setPageError(getErrorMessage(error));
      }
      return true;
    }
  }, [session, sessionId]);

  useEffect(() => {
    let active = true;
    async function initialize() {
      setPageLoading(true);
      setPageError("");
      async function startFromQr(qr) {
        const { data: table } = await api.get(`/public/qr/${encodeURIComponent(qr)}`);
        const { data: started } = await api.post("/public/session", { qrId: qr });
        const nextSession = { ...started, qrId: qr, table };
        sessionStorage.setItem("dd-customer-token", started.token);
        sessionStorage.setItem("dd-customer-session", JSON.stringify(nextSession));
        if (active) setSession(nextSession);
        await refresh(started.token, started.session.id);
      }
      try {
        let saved = null;
        try { saved = JSON.parse(sessionStorage.getItem("dd-customer-session") || "null"); } catch { saved = null; }
        if (qrId && saved?.qrId !== qrId) {
          setSession(null);
          setMenu(null);
          setOrders([]);
          setBill(null);
          setSummary(emptySummary);
          setCart([]);
        }
        if (qrId && saved?.qrId === qrId && saved?.token) {
          sessionStorage.setItem("dd-customer-token", saved.token);
          if (active) setSession(saved);
          const valid = await refresh(saved.token, saved.session?.id || saved.id);
          if (!valid && navigator.onLine) await startFromQr(qrId);
          else if (valid?.sessionStatus === "completed" && valid.bill?.status === "paid" && navigator.onLine) await startFromQr(qrId);
        } else if (qrId) {
          await startFromQr(qrId);
        } else if (saved?.token) {
          sessionStorage.setItem("dd-customer-token", saved.token);
          if (active) setSession(saved);
          const valid = await refresh(saved.token, saved.session?.id || saved.id);
          if (!valid && navigator.onLine && saved.qrId) await startFromQr(saved.qrId);
        } else if (active) {
          setSession(null);
          setMenu(null);
        }
      } catch (error) {
        if (active) {
          setSession(null);
          setPageError(getErrorMessage(error));
        }
      } finally {
        if (active) setPageLoading(false);
      }
    }
    initialize();
    return () => { active = false; };
  }, [qrId]); // A different QR starts a different table session.

  useEffect(() => {
    async function onOnline() {
      setOffline(false);
      const valid = await refresh();
      if (valid) return;
      let saved = null;
      try { saved = JSON.parse(sessionStorage.getItem("dd-customer-session") || "null"); } catch { saved = null; }
      if (!saved?.qrId) return;
      try {
        const { data: table } = await api.get(`/public/qr/${encodeURIComponent(saved.qrId)}`);
        const { data: started } = await api.post("/public/session", { qrId: saved.qrId });
        const nextSession = { ...started, qrId: saved.qrId, table };
        sessionStorage.setItem("dd-customer-token", started.token);
        sessionStorage.setItem("dd-customer-session", JSON.stringify(nextSession));
        setSession(nextSession);
        await refresh(started.token);
      } catch (error) {
        setPageError(getErrorMessage(error));
      }
    }
    function onOffline() { setOffline(true); }
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [refresh]);

  useEffect(() => {
    if (!session?.token) return undefined;
    let live = true;
    let socket;
    socketFor(session.token).then((connection) => {
      if (!live) return connection.disconnect();
      socket = connection;
      ["order:update", "bill:update", "service:update"].forEach((event) => connection.on(event, () => {
        refresh(session.token);
        emitUpdate();
      }));
    }).catch((error) => console.error("Could not start customer live updates:", error));
    return () => { live = false; socket?.disconnect(); };
  }, [session?.token, refresh]);

  useEffect(() => {
    function onShortcut(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        document.querySelector(".menu-search input")?.focus();
      }
    }
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    try { setCart(JSON.parse(sessionStorage.getItem(`dd-cart:${sessionId}`) || "[]")); } catch { setCart([]); }
  }, [sessionId]);

  useEffect(() => {
    if (sessionId) sessionStorage.setItem(`dd-cart:${sessionId}`, JSON.stringify(cart));
  }, [cart, sessionId]);

  useEffect(() => {
    if (summary.review) setReviewForm((current) => current || {
      foodRating: summary.review.food_rating || 1,
      serviceRating: summary.review.service_rating || 1,
      accuracyRating: summary.review.accuracy_rating || 1,
      waitingRating: summary.review.waiting_rating || 1,
      overallRating: summary.review.overall_rating || 5, comments: summary.review.comments || "",
      anonymous: Boolean(summary.review.anonymous), customerName: summary.review.customer_name || "",
    });
  }, [summary.review]);

  function addToCart(item, customizations = [], instructions = "") {
    const customization = customizations.join(", ");
    const key = `${item.id}:${customization}:${instructions}`;
    setCart((current) => {
      const existing = current.find((line) => line.key === key);
      if (existing) return current.map((line) => line.key === key ? { ...line, quantity: line.quantity + 1 } : line);
      return [...current, { key, item: { ...item, price: Number(item.price) }, quantity: 1, customization, specialInstructions: instructions }];
    });
    setCartPulse((current) => current + 1);
    setCustomItem(null);
  }

  function changeQuantity(key, amount) {
    setCart((current) => current.map((line) => line.key === key ? { ...line, quantity: line.quantity + amount } : line).filter((line) => line.quantity > 0));
  }

  function updateInstruction(key, specialInstructions) {
    setCart((current) => current.map((line) => line.key === key ? { ...line, specialInstructions } : line));
  }

  function openOrderPanel() {
    if (canStartAnotherOrder) {
      startAnotherOrder();
      return;
    }
    if (view !== "menu") setView("menu");
    if (window.matchMedia("(max-width: 850px)").matches) setCartOpen((open) => !open);
    else document.getElementById("customer-order-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function submitOrder() {
    if (!canOrder || offline || busy || !cart.length) return;
    setBusy(true);
    let idempotencyKey = sessionStorage.getItem(`dd-order-key:${sessionId}`);
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      sessionStorage.setItem(`dd-order-key:${sessionId}`, idempotencyKey);
    }
    try {
      const { data } = await api.post("/customer/orders", {
        idempotencyKey,
        items: cart.map((line) => ({
          menuItemId: line.item.id,
          quantity: line.quantity,
          customization: line.customization || "",
          specialInstructions: line.specialInstructions || "",
        })),
      });
      sessionStorage.removeItem(`dd-order-key:${sessionId}`);
      setCart([]);
      setCartOpen(false);
      notify(`Order ${data.order_number} is on its way to the kitchen. Keep browsing whenever you like.`);
      await refresh();
    } catch (error) {
      notify(getErrorMessage(error), "error");
    } finally { setBusy(false); }
  }

  async function requestBill() {
    if (!canOrder || offline || busy || !activeOrders.length) return;
    setSelectedTipPercent(0);
    setBillDialogOpen(true);
  }

  async function startAnotherOrder() {
    if (offline || busy || !canStartAnotherOrder) return;
    const saved = sessionStorage.getItem("dd-customer-session");
    const qr = session?.qrId || (() => {
      try { return JSON.parse(saved || "null")?.qrId; } catch { return null; }
    })();
    if (!qr) {
      notify("Scan your table QR code to start another order.", "error");
      return;
    }

    setBusy(true);
    try {
      const { data: started } = await api.post("/public/session", { qrId: qr });
      const nextSession = { ...started, qrId: qr };
      sessionStorage.setItem("dd-customer-token", started.token);
      sessionStorage.setItem("dd-customer-session", JSON.stringify(nextSession));
      setSession(nextSession);
      setOrders([]);
      setBill(null);
      setSummary(emptySummary);
      setCart([]);
      setView("menu");
      await refresh(started.token, started.session.id);
      notify("Your table is ready for another order.");
    } catch (error) {
      notify(getErrorMessage(error), "error");
    } finally { setBusy(false); }
  }

  async function submitBillRequest() {
    if (!canOrder || offline || busy || !activeOrders.length) return;
    if (!window.confirm(`Request the bill${selectedTipPercent ? ` with an optional ${selectedTipPercent}% tip` : ""}? Payment is confirmed separately by your server.`)) return;
    setBusy(true);
    try {
      const { data } = await api.post("/customer/bill", { tipPercent: selectedTipPercent });
      setBill(data);
      setBillDialogOpen(false);
      notify("Your bill request is with the team. Payment is confirmed separately by staff.");
      await refresh();
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setBusy(false); }
  }

  async function sendAssistance(event) {
    event.preventDefault();
    if (offline || busy) return;
    setBusy(true);
    try {
      await api.post("/customer/service-requests", { requestType: assistanceType, description: assistanceNote });
      setAssistanceOpen(false);
      setAssistanceNote("");
      notify("Your request is with the team. Someone will be over shortly.");
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setBusy(false); }
  }

  async function submitReview(event) {
    event.preventDefault();
    if (offline || busy || !reviewForm) return;
    setBusy(true);
    try {
      await api.post("/customer/reviews", reviewForm);
      setReviewSubmitted(true);
      notify("Thank you — your feedback means a lot.");
      await refresh();
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setBusy(false); }
  }

  async function shareTable() {
    const title = `${menu?.restaurant?.name || "E-Meza"} — Table ${menu?.tableNumber || ""}`.trim();
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title, text: `Order from ${menu?.restaurant?.name || "E-Meza"}`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      notify("Table link copied — share it with everyone at the table.", "success");
    } catch (error) {
      if (error?.name !== "AbortError") notify("This browser could not share the table link.", "error");
    }
  }

  if (pageLoading && !session) return <div className="customer-load-screen"><Brand /><div className="customer-loader"><span className="spinner" /><p>Setting your table…</p></div></div>;
  if (pageError && !session && qrId) return <QrError error={pageError} />;
  if (!session) return <WelcomePage notify={notify} theme={theme} toggleTheme={toggleTheme} />;
  if (!menu && pageError) return <QrError error={pageError} />;
  if (!menu) return <div className="customer-load-screen"><Brand /><div className="customer-loader menu-loader" aria-live="polite"><span className="spinner" /><div className="menu-loading-skeleton" aria-hidden="true"><i /><i /><i /></div><p>Bringing up the menu…</p></div></div>;

  const filteredItems = menu.items.filter((item) => {
    const matchesCategory = category === "all" || item.category_id === category;
    const matchesQuery = !query || `${item.name} ${item.description || ""}`.toLowerCase().includes(query.toLowerCase());
    return matchesCategory && matchesQuery;
  });
  const groupedItems = menu.categories.map((section) => ({ ...section, items: filteredItems.filter((item) => item.category_id === section.id) })).filter((section) => section.items.length);

  return (
    <div className="customer-app">
      {offline && <div className="offline-banner"><WifiOff size={15} /> You’re offline. The saved menu is viewable; reconnect before placing an order or requesting service.</div>}
      <header className="customer-header">
        <div className="customer-header-inner"><Brand />
          <div className="customer-place"><span className="customer-place-name">{menu.restaurant.name}</span><span className="table-chip"><span /> Table {menu.tableNumber}</span></div>
          <nav className="customer-nav" aria-label="Your visit">
            <button className={view === "menu" ? "selected" : ""} onClick={() => setView("menu")}>Menu</button>
            <button className={view === "orders" ? "selected" : ""} onClick={() => setView("orders")}>Your orders{activeOrders.length > 0 && <span className="nav-count">{activeOrders.length}</span>}</button>
            <button onClick={() => setAssistanceOpen(true)}>Need help?</button>
          </nav>
          <div className="customer-header-actions">
            <button type="button" className="icon-button" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}>{theme === "light" ? <Moon size={16} /> : <Sun size={16} />}</button>
            <button type="button" className="icon-button" onClick={shareTable} aria-label="Share this table menu"><Share2 size={16} /></button>

            <button className="button button-outline button-small header-cart" onClick={openOrderPanel} disabled={busy && canStartAnotherOrder}><ShoppingBag size={15} /><span>{canStartAnotherOrder ? "Order again" : "VIEW YOUR ORDER"}</span>{cart.length > 0 && <b key={cartPulse} className="cart-count-pop" aria-live="polite">{cart.reduce((sum, line) => sum + line.quantity, 0)}</b>}</button>
          </div>
        </div>
        <nav className="customer-mobile-nav" aria-label="Your visit">
          <button className={view === "menu" ? "selected" : ""} onClick={() => setView("menu")}>Menu</button>
          <button className={view !== "menu" ? "selected" : ""} onClick={() => setView("orders")}>Your orders{activeOrders.length > 0 && <span className="nav-count">{activeOrders.length}</span>}</button>
          <button onClick={() => setAssistanceOpen(true)}>Need help?</button>
        </nav>
      </header>

      <main className="customer-main" id="main-content">
        <div className="customer-welcome-row"><div><span className="eyebrow">MADE FOR THIS TABLE</span><h1>A good meal starts here<span>.</span></h1><p>Take your time. Everything is made fresh, just for you.</p></div><div className="table-confirmation"><span className="table-confirmation-icon"><Utensils size={17} /></span><span><strong>You're at Table {menu.tableNumber}</strong><small>Orders go straight to your server</small></span><CheckCircle2 size={17} /></div></div>
        {pageError && <div className="inline-error customer-error"><Info size={16} />{pageError}<button onClick={() => refresh()}>Try again</button></div>}
        <div className="customer-view-transition" key={view}>
        {view === "menu" ? <div className="customer-menu-layout">
          <section className="customer-menu-main">
            <div className="menu-discovery">
              <span className="eyebrow">THE MENU</span>
              <div className="menu-discovery-bottom"><h2>Find your new favorite.</h2><label className="menu-search"><Search size={16} /><input placeholder="Search the menu…" value={query} onChange={(e) => setQuery(e.target.value)} /><kbd>⌘ K</kbd></label></div>
            </div>
            <div className="menu-category-scroll" aria-label="Filter by menu category">
              <button type="button" aria-pressed={category === "all"} className={category === "all" ? "active" : ""} onClick={() => setCategory("all")}>Everything <span>{menu.items.length}</span></button>
              {menu.categories.map((section) => <button type="button" key={section.id} aria-pressed={category === section.id} className={category === section.id ? "active" : ""} onClick={() => setCategory(section.id)}>{section.name}</button>)}
            </div>
            <div className="menu-results-transition" key={category}>
            {groupedItems.length ? groupedItems.map((section) => <section className="guest-menu-section" key={section.id}>
              {category === "all" && <div className="guest-category-heading"><h3>{section.name}<span>.</span></h3>{section.description && <p>{section.description}</p>}</div>}
              <div className="guest-menu-grid">{section.items.map((item, index) => <DishCard item={item} index={index} currency={currency} onAdd={() => addToCart(item)} onCustomize={() => { setCustomItem(item); setSelectedCustomizations([]); setCustomInstructions(""); }} key={item.id} />)}</div>
            </section>) : <div className="no-results"><Search size={20} /><strong>{menu.items.length ? "Nothing on the menu just yet" : "This menu is being prepared"}</strong><span>{menu.items.length ? "Try another search or category." : "Please ask your server for help with today’s menu."}</span></div>}
            </div>
          </section>
          <aside className="customer-aside">
            <MenuOrderPanel
              cart={cart} currency={currency} subtotal={subtotal} taxAmount={taxAmount} serviceAmount={serviceAmount} total={total}
              settings={settings} online={!offline} canOrder={canOrder} busy={busy} expanded={cartOpen}
              activeOrders={activeOrders} orderedTotalCents={billSubtotalCents + billTaxCents + billServiceCents}
              bill={activeBill} canStartAnotherOrder={canStartAnotherOrder}
              onToggle={() => setCartOpen((open) => !open)} onQuantity={changeQuantity} onInstruction={updateInstruction}
              onSubmit={submitOrder} onRequestBill={requestBill} onOrderAgain={startAnotherOrder}
            />
            <div className="aside-note"><span className="aside-note-icon"><Sparkles size={16} /></span><span><strong>A note from the kitchen</strong><small>Good things take time. We prepare every plate fresh when you order.</small></span></div>
            <OrderTracker orders={orders} currency={currency} />
            <VisitActions
              canOrder={canOrder} online={!offline} bill={summary.bill || bill} summary={summary}
              onAssistance={() => setAssistanceOpen(true)} onBill={requestBill}
              disabled={busy || offline} activeOrders={activeOrders.length}
            />
            <div className="aside-footer"><span>Need something right away?</span><a href={menu.restaurant.phone ? `tel:${menu.restaurant.phone}` : "#"} onClick={(event) => { if (!menu.restaurant.phone) event.preventDefault(); }}>{menu.restaurant.phone || "Your server is just a wave away."}</a></div>
          </aside>
        </div> : view === "orders" ? <VisitPage orders={orders} summary={summary} bill={activeBill} currency={currency} onAssistance={() => setAssistanceOpen(true)} onBill={requestBill} onOrderAgain={startAnotherOrder} disabled={busy || offline} onReview={() => { setReviewSubmitted(false); setView("review"); }} /> : <ReviewPanel
          form={reviewForm || { foodRating: 0, serviceRating: 0, accuracyRating: 0, waitingRating: 0, overallRating: 0, comments: "", anonymous: true, customerName: "" }}
          setForm={setReviewForm} onSubmit={submitReview} busy={busy} submitted={reviewSubmitted}
          existing={summary.review} updatesAllowed={summary.allowReviewUpdates} onBack={() => setView("orders")}
        />}
        </div>
      </main>
      <SiteFooter
        tagline={`${menu.restaurant.name} · Table ${menu.tableNumber} · A little more thoughtful, every time.`}
        note={`© 2026 ${menu.restaurant.name} · Powered by E-Meza`}
        columns={[
          { title: "Your visit", links: [
            { label: "Browse the menu", onClick: () => setView("menu") },
            { label: "Your orders", onClick: () => setView("orders") },
            { label: "Ask for help", onClick: () => setAssistanceOpen(true) },
          ] },
          { title: "At your table", links: [
            { label: "Request the bill", onClick: () => (canOrder && activeOrders.length ? requestBill() : notify("Place an order first and your bill will be ready here.", "info")) },
            { label: "Your server", onClick: () => setAssistanceOpen(true) },
          ] },
        ]}
      />

      {customItem && <CustomizeDialog item={customItem} currency={currency} selected={selectedCustomizations} setSelected={setSelectedCustomizations} instructions={customInstructions} setInstructions={setCustomInstructions} onClose={() => setCustomItem(null)} onAdd={() => addToCart(customItem, selectedCustomizations, customInstructions)} />}
      {assistanceOpen && <AssistanceDialog tableNumber={menu.tableNumber} type={assistanceType} setType={setAssistanceType} note={assistanceNote} setNote={setAssistanceNote} onClose={() => setAssistanceOpen(false)} onSubmit={sendAssistance} busy={busy} offline={offline} />}
      {billDialogOpen && <BillRequestDialog
        tableNumber={menu.tableNumber} currency={currency} subtotalCents={billSubtotalCents} taxCents={billTaxCents} serviceCents={billServiceCents}
        tipCents={billTipCents} totalCents={billEstimateCents} tipOptions={tipOptions}
        selectedTipPercent={selectedTipPercent} setSelectedTipPercent={setSelectedTipPercent}
        onClose={() => setBillDialogOpen(false)} onSubmit={submitBillRequest} busy={busy} offline={offline}
      />}
    </div>
  );
}

function WelcomePage({ notify, theme, toggleTheme }) {
  return (
    <div className="welcome-page">
      <SiteNavbar
        theme={theme}
        toggleTheme={toggleTheme}
        active="home"
        links={[
          { id: "home", label: "Home", to: "/" },
          { id: "scan", label: "Scan a table", onClick: () => notify("Scan the QR code on your restaurant table to get started.", "info") },
          { id: "reserve", label: "Reserve a table", to: "/reserve" },
        ]}
        action={<Link className="button button-outline button-small" to="/admin" aria-label="Restaurant sign in">Restaurant sign in <ArrowRight size={14} /></Link>}
      />
      <main className="welcome-hero" id="main-content">
        <video className="hero-video" autoPlay muted loop playsInline preload="metadata" aria-hidden="true"
          onCanPlay={(event) => event.currentTarget.classList.add("is-ready")}
          onError={(event) => { event.currentTarget.style.display = "none"; }}>
          <source src="/media/header.mp4" type="video/mp4" />
        </video>
        <div className="hero-scrim" aria-hidden="true" />
        <div className="welcome-hero-inner">
        <div className="welcome-copy"><span className="eyebrow"><span className="eyebrow-dot" /> MADE FOR YOUR TABLE</span><h1>Stay a little<br />longer. <em>Eat a little<br />better.</em></h1><p>Take a seat, scan the code, and settle into the good part. Your menu, your order, and your server — right here when you need them.</p><div className="welcome-points"><span><Check size={14} /> Made fresh, just for you</span><span><Check size={14} /> Order in a few taps</span></div><button className="welcome-scan-prompt" onClick={() => notify("Scan the QR code on your restaurant table to get started.", "info")}><span className="scan-icon"><ArrowDown size={17} /></span><span><strong>Seated at a table?</strong><small>Scan your table’s QR code to see the menu.</small></span></button><Link className="button button-outline welcome-reserve-button" to="/reserve">Reserve a table <ArrowRight size={15} /></Link>
        <Link className="welcome-admin-link" to="/admin">Restaurant or staff? <span>Open your workspace <ArrowRight size={14} /></span></Link></div>
        <div className="welcome-floating-card"><span className="floating-card-mark"><Utensils size={16} /></span><span><strong>Every plate, made fresh</strong><small>From the first order to the last bite.</small></span><span className="online-dot" /></div>
        </div>
      </main>
      <SiteFooter
        tagline="Good food. Thoughtful service. A little more room to enjoy it."
        columns={[
          { title: "Guests", links: [
            { label: "Scan a table QR", onClick: () => notify("Scan the QR code on your restaurant table to get started.", "info") },
            { label: "Reserve a table", to: "/reserve" },
          ] },
          { title: "Restaurant", links: [
            { label: "Staff sign in", to: "/admin" },
          ] },
        ]}
      />
    </div>
  );
}

function QrError({ error }) {
  return <div className="qr-error-page"><Brand /><div className="qr-error-card"><span className="qr-error-icon"><Info size={23} /></span><span className="eyebrow">A QUICK MOMENT</span><h1>We couldn't find this table.</h1><p>{error}</p><p>Please check the QR code or ask a member of the team for a hand.</p><Link className="button button-dark" to="/">Back to E-Meza <ArrowRight size={15} /></Link></div></div>;
}

function DishCard({ item, index, currency, onAdd, onCustomize }) {
  const available = item.availability === "available";
  const [imageLoaded, setImageLoaded] = useState(false);
  return (
    <article className={`dish-card ${!available ? "dish-unavailable" : ""}`} style={{ "--card-index": index % 8 }}>
      <div className="dish-image-wrap">{item.image_url ? <img className={imageLoaded ? "image-loaded" : ""} src={assetUrl(item.image_url)} alt={item.name} loading="lazy" onLoad={() => setImageLoaded(true)} onError={(event) => event.currentTarget.classList.add("image-failed")} /> : <div className="dish-placeholder"><Utensils size={23} /></div>}
        {!available && <span className="sold-out-tag">{item.availability === "sold_out" ? "Sold out" : "Unavailable"}</span>}
        {available && <button className="dish-add" onClick={onAdd} aria-label={`Add ${item.name} to your order`}><Plus size={19} /></button>}
      </div>
      <div className="dish-card-info"><div className="dish-name-line"><h4>{item.name}</h4><strong>{formatMoney(item.price, currency)}</strong></div><p>{item.description || "A little something delicious, prepared fresh."}</p>
        {available && <button className="dish-customize" onClick={onCustomize}>{item.customization_options?.length ? "Customize" : "Add a note"} <ArrowRight size={12} /></button>}
      </div>
    </article>
  );
}

function OrderTracker({ orders, currency }) {
  const current = orders.find((order) => ["pending", "confirmed", "preparing", "ready"].includes(order.status));
  if (!current) return (
    <div className="tracker-empty"><div className="tracker-empty-icon"><ShoppingBag size={18} /></div><strong>Good things are on the way</strong><p>Place your first order and we’ll keep you in the loop.</p></div>
  );
  const steps = ["pending", "confirmed", "preparing", "ready", "served"];
  const position = steps.indexOf(current.status);
  return (
    <div className="order-tracker"><div className="tracker-heading"><span className="eyebrow">ON ITS WAY</span><span className={`status-pill status-${current.status}`}>{current.status === "preparing" ? "In the kitchen" : titleCase(current.status)}</span></div><div className="tracker-order-name"><strong>{current.order_number}</strong><small>{formatTime(current.created_at)} · {formatMoney(current.total, currency)}</small></div>
      <div className="tracker-steps">{steps.slice(0, 4).map((step, index) => <div className={`tracker-step ${index <= position ? "step-done" : ""} ${index === position ? "step-current" : ""}`} key={step}><span>{index < position ? <Check size={12} /> : index + 1}</span><small>{step === "pending" ? "Received" : step === "confirmed" ? "Confirmed" : step === "preparing" ? "Cooking" : "Ready"}</small></div>)}</div>
      <div className="tracker-message"><span className="live-dot" />{current.status === "pending" ? "Your order is with the team." : current.status === "ready" ? "Your plate is ready — your server will bring it over." : "The kitchen is taking good care of it."}</div>
    </div>
  );
}

function VisitActions({ canOrder, online, bill, summary, onAssistance, onBill, disabled, activeOrders }) {
  const isPaid = bill?.status === "paid";
  return (
    <div className="visit-actions">
      <button className="assistance-button" onClick={onAssistance} disabled={disabled || summary.sessionStatus !== "open"}><span><Bell size={16} /></span><strong>Need a hand?</strong><small>Call a waiter, or ask for water, napkins and more.</small><ArrowRight size={15} /></button>
      {bill ? <div className="bill-requested"><span className="bill-request-icon">{isPaid ? <CheckCircle2 size={17} /> : <Clock3 size={17} />}</span><div><strong>{isPaid ? "Payment confirmed" : "Bill requested"}</strong><small>{isPaid ? "Thanks for dining with us." : bill.status === "issued" ? "Your bill is ready with the team." : "Your server will be with you shortly."}</small></div><span className={`status-pill status-${bill.status}`}>{titleCase(bill.status)}</span><small className="bill-separation-note">Payment is only complete after staff confirmation.</small></div> : <button className="request-bill-button" onClick={onBill} disabled={disabled || !online || !canOrder || !activeOrders}><span className="bill-receipt-icon"><CreditCard size={16} /></span><span><strong>Request the bill</strong><small>{activeOrders ? "The team will bring your itemised check." : "Ready when you are — place an order first."}</small></span><ArrowRight size={15} /></button>}
      {summary.sessionStatus === "completed" && !summary.review && <span className="review-invite"><Star size={14} /> We’d love to hear how it went.</span>}
    </div>
  );
}

function VisitPage({ orders, summary, bill, currency, onAssistance, onBill, onOrderAgain, disabled, onReview }) {
  const paid = bill?.status === "paid";
  return (
    <section className="visit-page">
      <div className="visit-page-title"><div><span className="eyebrow">YOUR TABLE, YOUR PACE</span><h2>Your visit<span>.</span></h2><p>Everything you’ve ordered and everything happening next.</p></div><button className="button button-outline button-small" onClick={onAssistance}><Bell size={14} /> Need a hand?</button></div>
      {orders.length ? <div className="visit-order-list">{orders.map((order) => <article className="visit-order-card" key={order.id}>
        <div className="visit-order-head"><div><span className="order-number">{order.order_number}</span><small>{formatDate(order.created_at)}</small></div><span className={`status-pill status-${order.status}`}>{titleCase(order.status)}</span>{order.payment_status === "paid" && <span className="status-pill status-paid">Paid</span>}<strong>{formatMoney(order.total, currency)}</strong></div>
        <div className="visit-order-items">{order.items.map((item, index) => <div key={`${order.id}-${index}`}><span>{item.quantity} × {item.item_name}{item.customization && <small> · {item.customization}</small>}{item.special_instructions && <small className="instruction-note">“{item.special_instructions}”</small>}</span><strong>{formatMoney(Number(item.unit_price) * item.quantity, currency)}</strong></div>)}</div>
        {["pending", "confirmed", "preparing", "ready"].includes(order.status) && <div className="customer-progress-line"><span><i style={{ width: `${({ pending: 18, confirmed: 40, preparing: 70, ready: 100 })[order.status]}%` }} /></span><small>{order.status === "preparing" ? "Fresh from the kitchen" : order.status === "ready" ? "Ready for your table" : order.status === "confirmed" ? "Your order is confirmed" : "The team has your order"}</small></div>}
      </article>)}</div> : <div className="visit-empty"><span className="empty-icon"><ShoppingBag size={21} /></span><h3>No orders just yet</h3><p>Take a look at the menu and order when you’re ready.</p></div>}
      <div className="visit-lower-grid"><section className="visit-bill-card"><span className="eyebrow">THE CHECK</span><h3>{paid ? "All settled, thank you." : bill ? "Your bill is with the team." : "Whenever you’re ready."}</h3><p>{paid ? "Your payment was confirmed by the restaurant. We hope you had a lovely time." : bill ? "Your server will bring your itemised bill. Payment is confirmed separately by the team." : "Your current order total is calculated with any applicable tax or service charge."}</p>{bill ? <div className="visit-bill-total"><span>{bill.status === "paid" ? "Paid" : "Amount due"}</span><strong>{formatMoney(bill.total, currency)}</strong><span className={`status-pill status-${bill.status}`}>{titleCase(bill.status)}</span>{Number(bill.tip_amount) > 0 && <small className="visit-tip-note">Includes your optional {formatMoney(bill.tip_amount, currency)} tip.</small>}{paid && <button className="button button-dark" onClick={onOrderAgain} disabled={disabled}>Order again <ArrowRight size={15} /></button>}</div> : <button className="button button-dark" onClick={onBill} disabled={disabled || !orders.length}><CreditCard size={15} /> Request the bill</button>}</section>
        <section className="visit-bill-card visit-rating-card"><span className="eyebrow">AFTER THE LAST BITE</span><h3>{summary.review ? "Thanks for sharing." : "How was your visit?"}</h3><p>{summary.review ? "Your feedback helps the team make every visit a little better." : paid ? "Your bill is settled. We’d love a moment of your time." : "Once your bill is paid, you can leave a quick note for the team."}</p>{summary.review ? <div className="submitted-rating"><span>{"★".repeat(summary.review.overall_rating)}{"☆".repeat(5 - summary.review.overall_rating)}</span> Your review is in</div> : <button className="button button-outline" onClick={onReview} disabled={!paid}>Leave a review <ArrowRight size={14} /></button>}</section></div>
    </section>
  );
}

function MenuOrderPanel({
  cart, currency, subtotal, taxAmount, serviceAmount, total, settings, online, canOrder, busy,
  expanded, activeOrders, orderedTotalCents, bill, canStartAnotherOrder, onToggle, onQuantity,
  onInstruction, onSubmit, onRequestBill, onOrderAgain,
}) {
  const itemCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <section id="customer-order-panel" className={`customer-order-panel${expanded ? " is-expanded" : ""}`} aria-label="View your order">
      <div className="customer-order-panel-heading">
        <span className="customer-order-panel-title"><ShoppingBag size={16} /><span><strong>View your order</strong><small>{itemCount ? `${itemCount} ${itemCount === 1 ? "item" : "items"} selected` : "Your order is empty"}</small></span></span>
        <span className="customer-order-panel-total">{formatMoney(total, currency)}</span>
      </div>
      <button className="customer-order-panel-mobile-toggle" aria-expanded={expanded} aria-controls="customer-order-panel-content" onClick={onToggle}>
        <span className="customer-order-panel-title"><ShoppingBag size={16} /><span><strong>VIEW YOUR ORDER</strong><small>{itemCount ? `${itemCount} ${itemCount === 1 ? "item" : "items"} · ${formatMoney(total, currency)}` : "Continue browsing the menu"}</small></span></span>
        <span className="customer-order-panel-mobile-action">{expanded ? "Close" : "View"} <ChevronDown size={15} /></span>
      </button>
      <div id="customer-order-panel-content" className="customer-order-panel-content">
        {cart.length ? <div className="customer-order-lines">{cart.map((line) => (
          <article className="customer-order-line" key={line.key}>
            <div className="customer-order-line-heading"><strong>{line.item.name}</strong><span>{formatMoney(line.item.price * line.quantity, currency)}</span></div>
            <small>{formatMoney(line.item.price, currency)} each{line.customization ? ` · ${line.customization}` : ""}</small>
            <label className="customer-order-note"><span>Note for the kitchen</span><input aria-label={`Kitchen note for ${line.item.name}`} value={line.specialInstructions} onChange={(event) => onInstruction(line.key, event.target.value)} maxLength={500} placeholder="Anything we should know?" /></label>
            <div className="quantity-control"><button aria-label={`Remove one ${line.item.name}`} onClick={() => onQuantity(line.key, -1)}><Minus size={13} /></button><strong key={line.quantity} className="quantity-value">{line.quantity}</strong><button aria-label={`Add one ${line.item.name}`} onClick={() => onQuantity(line.key, 1)}><Plus size={13} /></button></div>
          </article>
        ))}</div> : <p className="customer-order-empty">Add dishes from the menu and they’ll appear here.</p>}
        <div className="customer-order-totals">
          {cart.length > 0 && <>
            <div><span>Subtotal</span><span>{formatMoney(subtotal, currency)}</span></div>
            {Number(settings.taxPercent) > 0 && <div><span>Tax · {Number(settings.taxPercent)}%</span><span>{formatMoney(taxAmount, currency)}</span></div>}
            {Number(settings.serviceChargePercent) > 0 && <div><span>Service · {Number(settings.serviceChargePercent)}%</span><span>{formatMoney(serviceAmount, currency)}</span></div>}
            <div className="customer-order-total"><strong>This order</strong><strong>{formatMoney(total, currency)}</strong></div>
          </>}
          {activeOrders.length > 0 && <div className="customer-session-total"><span>{bill ? "Bill total" : `${activeOrders.length} ${activeOrders.length === 1 ? "order" : "orders"} placed`}</span><strong>{formatMoney(orderedTotalCents / 100, currency)}</strong></div>}
        </div>
        {bill ? <div className="customer-order-bill-status"><span className={`status-pill status-${bill.status}`}>{bill.status === "paid" ? "Payment confirmed" : "Bill requested"}</span>{canStartAnotherOrder && <button className="button button-dark" onClick={onOrderAgain} disabled={busy || !online}>Order again <ArrowRight size={14} /></button>}</div> : <div className="customer-order-actions">
          <button className="button button-dark cart-submit" disabled={!cart.length || !canOrder || !online || busy} onClick={onSubmit}>{busy ? <><span className="button-spinner" /> Placing order…</> : "Place Order"} <ArrowRight size={15} /></button>
          <button className="customer-request-bill" disabled={!canOrder || !online || busy || !activeOrders.length} onClick={onRequestBill}><CreditCard size={14} /> Request Bill{activeOrders.length > 0 && <span>{formatMoney(orderedTotalCents / 100, currency)}</span>}</button>
        </div>}
        {!online && <div className="cart-offline-warning"><WifiOff size={14} /> Reconnect before placing an order.</div>}
        <span className="secure-order-note"><CheckCircle2 size={13} /> No payment is taken in the app.</span>
      </div>
    </section>
  );
}

function CustomizeDialog({ item, currency, selected, setSelected, instructions, setInstructions, onClose, onAdd }) {
  function toggle(option) {
    setSelected((current) => current.includes(option) ? current.filter((value) => value !== option) : [...current, option]);
  }
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card customer-dialog" role="dialog" aria-modal="true" aria-labelledby="customize-title">
        {item.image_url && <div className="customize-item-image"><img src={assetUrl(item.image_url)} alt={item.name} /></div>}
        <div className="modal-header"><div><span className="eyebrow">MADE YOUR WAY</span><h2 id="customize-title">{item.name}</h2><p>{item.description}</p></div><button className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button></div>
        {item.customization_options?.length > 0 && <fieldset className="customization-fieldset"><legend>A little preference <small>Choose any that sound good.</small></legend>{item.customization_options.map((option) => <label key={option} className="customization-choice"><span>{option}</span><input type="checkbox" checked={selected.includes(option)} onChange={() => toggle(option)} /><i>{selected.includes(option) && <Check size={12} />}</i></label>)}</fieldset>}
        <label className="modal-note-label">Anything else for the kitchen?<textarea rows={3} maxLength={500} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Allergies, a little extra sauce, or any special request…" /></label>
        <div className="modal-actions"><button className="button button-outline" onClick={onClose}>Not now</button><button className="button button-dark" onClick={onAdd}><Plus size={15} /> Add · {formatMoney(item.price, currency)}</button></div>
      </section>
    </div>
  );
}

function BillRequestDialog({ tableNumber, currency, subtotalCents, taxCents, serviceCents, tipCents, totalCents, tipOptions, selectedTipPercent, setSelectedTipPercent, onClose, onSubmit, busy, offline }) {
  const choices = [0, ...tipOptions.filter((option) => option !== 0)];
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card customer-dialog tip-dialog" role="dialog" aria-modal="true" aria-labelledby="bill-request-title">
        <div className="modal-header"><div><span className="eyebrow">A THOUGHTFUL FINISH</span><h2 id="bill-request-title">Request your bill</h2><p>Your server will bring the itemised check to Table {tableNumber}. Payment is confirmed separately by staff.</p></div><button className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button></div>
        <div className="tip-choice-section"><div><strong>Leave an optional tip?</strong><small>Tips are calculated on the food subtotal. No tip is selected automatically.</small></div><div className="tip-choice-grid">{choices.map((percent) => <button type="button" className={selectedTipPercent === percent ? "selected" : ""} aria-pressed={selectedTipPercent === percent} onClick={() => setSelectedTipPercent(percent)} key={percent}><strong>{percent === 0 ? "No tip" : `${percent}%`}</strong><small>{percent === 0 ? "That’s okay" : formatMoney(Math.round(subtotalCents * percent / 100) / 100, currency)}</small></button>)}</div></div>
        <div className="bill-estimate-lines"><div><span>Subtotal</span><span>{formatMoney(subtotalCents / 100, currency)}</span></div>{taxCents > 0 && <div><span>Tax</span><span>{formatMoney(taxCents / 100, currency)}</span></div>}{serviceCents > 0 && <div><span>Service charge</span><span>{formatMoney(serviceCents / 100, currency)}</span></div>}{tipCents > 0 && <div><span>Optional tip · {selectedTipPercent}%</span><span>{formatMoney(tipCents / 100, currency)}</span></div>}<div className="bill-estimate-total"><strong>Estimated amount due</strong><strong>{formatMoney(totalCents / 100, currency)}</strong></div></div>
        {offline && <div className="cart-offline-warning"><WifiOff size={14} /> Reconnect before sending a bill request.</div>}
        <div className="modal-actions"><button type="button" className="button button-outline" onClick={onClose}>Not yet</button><button type="button" className="button button-dark" disabled={busy || offline} onClick={onSubmit}>{busy ? "Sending request…" : "Request the bill"} <ArrowRight size={14} /></button></div>
      </section>
    </div>
  );
}

function AssistanceDialog({ tableNumber, type, setType, note, setNote, onClose, onSubmit, busy, offline }) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card customer-dialog" role="dialog" aria-modal="true" aria-labelledby="assistance-title">
        <div className="modal-header"><div><span className="eyebrow">WE’RE RIGHT HERE</span><h2 id="assistance-title">How can we help?</h2><p>Your server will see this request for Table {tableNumber}.</p></div><button className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button></div>
        <form className="modal-form" onSubmit={onSubmit}><label>What would you like?<select value={type} onChange={(e) => setType(e.target.value)}><option value="waiter">A waiter for our table</option><option value="water">A glass of water</option><option value="cutlery">Extra cutlery</option><option value="napkins">Extra napkins</option><option value="cleaning">Please clean our table</option><option value="assistance">A little assistance</option><option value="other">Something else</option></select></label><label>A note for your server <span className="optional">Optional</span><textarea rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything that would be helpful to know…" /></label>{offline && <div className="cart-offline-warning"><WifiOff size={14} /> Reconnect before sending a request.</div>}<div className="modal-actions"><button type="button" className="button button-outline" onClick={onClose}>Maybe later</button><button className="button button-dark" disabled={busy || offline}>{busy ? "Sending…" : "Let the team know"} <ArrowRight size={14} /></button></div></form>
      </section>
    </div>
  );
}

function ReviewPanel({ form, setForm, onSubmit, busy, submitted, existing, updatesAllowed, onBack }) {
  if (submitted) return <div className="review-thanks"><span className="thanks-mark"><Heart size={20} /></span><span className="eyebrow">THANK YOU, TRULY</span><h2>Your words make a difference.</h2><p>We’ve shared your feedback with the team. We hope to see you again soon.</p><button className="button button-dark" onClick={onBack}>Back to your visit <ArrowRight size={15} /></button></div>;
  if (existing && !updatesAllowed) return <div className="review-thanks"><span className="thanks-mark"><CheckCircle2 size={20} /></span><span className="eyebrow">ALREADY SHARED</span><h2>Thanks for taking the time.</h2><p>Your review has already been sent to the team.</p><button className="button button-outline" onClick={onBack}>Back to your visit</button></div>;
  const dimensions = [
    ["foodRating", "Food quality"], ["serviceRating", "Staff service"],
    ["accuracyRating", "Order accuracy"], ["waitingRating", "Waiting time"],
    ["overallRating", "Overall experience"],
  ];
  const allRated = dimensions.every(([key]) => Number(form[key]) >= 1 && Number(form[key]) <= 5);
  return (
    <section className="review-form-card">
      <button className="text-button review-back" onClick={onBack}><ArrowLeft size={14} /> Back to your visit</button>
      <span className="eyebrow">{existing ? "A SECOND THOUGHT" : "AFTER THE LAST BITE"}</span><h2>How did we do?</h2><p>A few honest words help us make the next visit even better.</p>
      <form onSubmit={onSubmit}><div className="review-stars-grid">{dimensions.map(([key, label]) => <div className="rating-input-row" key={key}><span>{label}</span><div role="radiogroup" aria-label={label}>{[1, 2, 3, 4, 5].map((rating) => <button type="button" key={rating} role="radio" aria-checked={form[key] === rating} aria-label={`${rating} ${rating === 1 ? "star" : "stars"} for ${label}`} onClick={() => setForm({ ...form, [key]: rating })}><Star size={22} fill={rating <= form[key] ? "currentColor" : "none"} /></button>)}</div></div>)}</div>
        <label className="review-textarea-label">Anything you’d like us to know?<textarea rows={5} maxLength={2000} value={form.comments} onChange={(e) => setForm({ ...form, comments: e.target.value })} placeholder="A favorite dish, a small suggestion, or just a hello…" /></label>
        <label className="anonymous-option"><input type="checkbox" checked={form.anonymous} onChange={(e) => setForm({ ...form, anonymous: e.target.checked })} /><span>Send this feedback anonymously</span></label>
        {!form.anonymous && <label className="review-name-label">Your name <span className="optional">Optional</span><input value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} maxLength={120} placeholder="What should we call you?" /></label>}
        {!allRated && <p className="rating-required-note">Choose a rating for each part of your visit before sending.</p>}
        <button className="button button-dark review-submit" disabled={busy || !allRated}>{busy ? "Sending your note…" : existing ? "Update my review" : "Send feedback"} <ArrowRight size={15} /></button>
      </form>
    </section>
  );
}

function titleCase(value = "") {
  return value.split(/[_\s]+/).map((part) => part ? `${part[0].toUpperCase()}${part.slice(1)}` : "").join(" ");
}
