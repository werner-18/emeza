import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowRight, Bell, CalendarDays, Check, CheckCheck, ChefHat,
  ChevronDown, CircleDollarSign, ClipboardList, Clock3, Download, FileText, Flame, LayoutDashboard,
  LogOut, MessageSquare, MoreHorizontal, Moon, Pencil, Plus, Printer, RefreshCw, Search, Settings,
  ShieldCheck, ShoppingBag, Star, Store, Table2, TicketCheck, Trash2, Upload, UserRound, Users, X,
  Sun,
} from "lucide-react";
import QRCode from "qrcode";
import { Link } from "react-router-dom";
import { api, assetUrl, emitUpdate, formatDate, formatMoney, formatTime, getErrorMessage, socketFor } from "../lib/api.js";
import { Brand, EmptyState, LoadingState, SectionTitle } from "../components/Brand.jsx";
import { AdminInstall } from "../components/AdminInstall.jsx";
import { OfflineNotice } from "../components/SystemStatus.jsx";
import { KitchenPage } from "./admin/KitchenPage.jsx";
import { AdminReservationsPage } from "./admin/ReservationsPage.jsx";
import { CustomersPage } from "./admin/CustomersPage.jsx";

const navigation = [
  { id: "overview", label: "Overview", icon: LayoutDashboard, staffOnly: true },
  { id: "orders", label: "Orders", icon: ClipboardList, badge: true, staffOnly: true },
  { id: "kitchen", label: "Kitchen display", icon: Flame, staffOnly: true },
  { id: "tables", label: "Tables & QR", icon: Table2, staffOnly: true },
  { id: "menu", label: "Menu", icon: ChefHat, staffOnly: true },
  { id: "bills", label: "Billing", icon: CircleDollarSign, badge: true, staffOnly: true },
  { id: "service", label: "Service requests", icon: Bell, badge: true, staffOnly: true },
  { id: "reservations", label: "Reservations", icon: CalendarDays, staffOnly: true },
  { id: "customers", label: "Customers", icon: UserRound, staffOnly: true },
  { id: "notifications", label: "Notifications", icon: Bell, staffOnly: true },
  { id: "reviews", label: "Reviews", icon: MessageSquare, staffOnly: true },
  { id: "reports", label: "Reports", icon: Activity, staffOnly: true },
  { id: "settings", label: "Settings", icon: Settings, staffOnly: true },
  { id: "staff", label: "Staff management", icon: Users, adminOnly: true },
];

const defaultStatuses = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["served", "cancelled"],
  served: [],
  cancelled: [],
};

let notificationAudioContext;

async function playNotificationSound(type) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error("Audio is not supported by this browser.");
  notificationAudioContext ||= new AudioContextClass();
  await notificationAudioContext.resume();
  const patterns = {
    order: [660, 880],
    service_request: [520, 720],
    bill: [740, 560],
    reservation: [600, 840],
  };
  const frequencies = patterns[type];
  if (!frequencies) throw new Error("Unknown notification sound.");
  frequencies.forEach((frequency, index) => {
    const oscillator = notificationAudioContext.createOscillator();
    const volume = notificationAudioContext.createGain();
    const startAt = notificationAudioContext.currentTime + index * 0.16;
    oscillator.frequency.setValueAtTime(frequency, startAt);
    oscillator.type = "sine";
    volume.gain.setValueAtTime(0.0001, startAt);
    volume.gain.exponentialRampToValueAtTime(0.07, startAt + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.13);
    oscillator.connect(volume);
    volume.connect(notificationAudioContext.destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + 0.14);
  });
}

function useReloadOnLiveEvent(refreshKey) {
  return refreshKey;
}

function getToken() {
  return sessionStorage.getItem("dd-admin-token") || "";
}

export default function AdminPage({ theme, toggleTheme, notify }) {
  const [token, setToken] = useState(getToken);
  const [profile, setProfile] = useState(null);
  const [authLoading, setAuthLoading] = useState(Boolean(getToken()));
  const [section, setSection] = useState("overview");
  const [refreshKey, setRefreshKey] = useState(0);
  const [mobileNav, setMobileNav] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [notificationUnreadCount, setNotificationUnreadCount] = useState(0);
  const [notificationPopups, setNotificationPopups] = useState([]);
  const [dismissingNotificationIds, setDismissingNotificationIds] = useState([]);
  const [notificationFilter, setNotificationFilter] = useState("all");
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationHasMore, setNotificationHasMore] = useState(false);
  const [notificationSoundEnabled, setNotificationSoundEnabled] = useState(false);
  const [notificationSoundBlocked, setNotificationSoundBlocked] = useState(false);
  const [notificationTarget, setNotificationTarget] = useState(null);
  const seenNotificationIds = useRef(new Set());
  const notificationCenterLoaded = useRef(false);
  const notificationFilterRef = useRef(notificationFilter);
  const dismissingNotificationIdsRef = useRef(new Set());
  notificationFilterRef.current = notificationFilter;
  const clearNotificationTarget = useCallback(() => setNotificationTarget(null), []);

  useEffect(() => {
    let active = true;
    if (!token) {
      setAuthLoading(false);
      setProfile(null);
      return () => { active = false; };
    }
    setAuthLoading(true);
    api.get("/admin/me")
      .then(({ data }) => { if (active) setProfile(data); })
      .catch((error) => {
        if (!active) return;
        sessionStorage.removeItem("dd-admin-token");
        setToken("");
        setProfile(null);
        if (error.response?.status !== 401) notify(getErrorMessage(error), "error");
      })
      .finally(() => { if (active) setAuthLoading(false); });
    return () => { active = false; };
  }, [token, notify]);

  useEffect(() => {
    if (!profile) {
      setNotifications([]);
      setNotificationUnreadCount(0);
      setNotificationPopups([]);
      seenNotificationIds.current.clear();
      notificationCenterLoaded.current = false;
      return;
    }
    setNotificationSoundEnabled(localStorage.getItem(`e-meza-notification-sound:${profile.user.id}`) === "true");
    setNotificationSoundBlocked(false);
  }, [profile?.user.id]);

  const receiveNotification = useCallback((notification) => {
    if (!notification?.id || seenNotificationIds.current.has(notification.id)) return;
    seenNotificationIds.current.add(notification.id);
    setNotifications((current) => [notification, ...current.filter((item) => item.id !== notification.id)].slice(0, 100));
    setNotificationUnreadCount((count) => count + 1);
    setNotificationPopups((current) => [notification, ...current.filter((item) => item.id !== notification.id)].slice(0, 3));
    if (notificationSoundEnabled) {
      playNotificationSound(notification.event_type).then(() => setNotificationSoundBlocked(false))
        .catch(() => setNotificationSoundBlocked(true));
    }
  }, [notificationSoundEnabled]);

  const loadNotifications = useCallback(async ({ filter = "all", offset = 0, append = false, announceNew = false } = {}) => {
    if (!append) setNotificationLoading(true);
    try {
      const { data } = await api.get("/admin/notifications", { params: { filter, limit: 50, offset } });
      const freshUnread = data.notifications.filter((item) => !item.is_read && !seenNotificationIds.current.has(item.id));
      if (announceNew) freshUnread.forEach(receiveNotification);
      for (const item of data.notifications) seenNotificationIds.current.add(item.id);
      setNotifications((current) => append
        ? [...current, ...data.notifications.filter((item) => !current.some((existing) => existing.id === item.id))]
        : data.notifications);
      setNotificationUnreadCount(data.unreadCount);
      setNotificationHasMore(data.hasMore);
      notificationCenterLoaded.current = true;
    } catch (error) {
      notify(getErrorMessage(error), "error");
    } finally {
      if (!append) setNotificationLoading(false);
    }
  }, [notify, receiveNotification]);

  useEffect(() => {
    if (!token || !["staff", "restaurant_admin"].includes(profile?.user.role)) return undefined;
    let live = true;
    let socket;
    loadNotifications({ filter: notificationFilterRef.current });
    socketFor(token).then((connection) => {
      if (!live) return connection.disconnect();
      socket = connection;
      connection.on("connect", () => {
        loadNotifications({ filter: notificationFilterRef.current, announceNew: notificationCenterLoaded.current });
      });
      connection.on("notification:new", receiveNotification);
      if (connection.connected) loadNotifications({ filter: notificationFilterRef.current, announceNew: notificationCenterLoaded.current });
      ["order:new", "order:update", "order:delete", "bill:new", "bill:update", "bill:delete", "service:new", "service:update", "reservation:new", "reservation:update", "review:new"].forEach((event) => {
        connection.on(event, () => {
          setRefreshKey((key) => key + 1);
        });
      });
    }).catch((error) => console.error("Could not start live updates:", error));
    return () => {
      live = false;
      socket?.disconnect();
    };
  }, [token, notify, profile?.user.role, loadNotifications, receiveNotification]);

  function signOut() {
    sessionStorage.removeItem("dd-admin-token");
    setToken("");
    setProfile(null);
    setAuthLoading(false);
    setSection("overview");
    setMobileNav(false);
    setNotifications([]);
    setNotificationUnreadCount(0);
    setNotificationPopups([]);
    setNotificationTarget(null);
    setDismissingNotificationIds([]);
    seenNotificationIds.current.clear();
    dismissingNotificationIdsRef.current.clear();
    notificationCenterLoaded.current = false;
  }

  async function markNotificationRead(notification) {
    if (notification.is_read) return true;
    try {
      await api.patch(`/admin/notifications/${notification.id}/read`);
      setNotifications((current) => notificationFilter === "unread"
        ? current.filter((item) => item.id !== notification.id)
        : current.map((item) => item.id === notification.id ? { ...item, is_read: true } : item));
      setNotificationPopups((current) => current.filter((item) => item.id !== notification.id));
      setNotificationUnreadCount((count) => Math.max(0, count - 1));
      return true;
    } catch (error) {
      notify(getErrorMessage(error), "error");
      return false;
    }
  }

  async function markAllNotificationsRead() {
    try {
      await api.patch("/admin/notifications/read-all");
      setNotifications((current) => notificationFilter === "unread" ? [] : current.map((item) => ({ ...item, is_read: true })));
      setNotificationPopups([]);
      setNotificationUnreadCount(0);
      await loadNotifications({ filter: notificationFilter });
    } catch (error) {
      notify(getErrorMessage(error), "error");
    }
  }

  async function dismissNotification(notification) {
    if (dismissingNotificationIdsRef.current.has(notification.id)) return;
    dismissingNotificationIdsRef.current.add(notification.id);
    try {
      await api.delete(`/admin/notifications/${notification.id}`);
      setDismissingNotificationIds((current) => [...current, notification.id]);
      window.setTimeout(() => {
        setNotifications((current) => current.filter((item) => item.id !== notification.id));
        setNotificationPopups((current) => current.filter((item) => item.id !== notification.id));
        setDismissingNotificationIds((current) => current.filter((id) => id !== notification.id));
        dismissingNotificationIdsRef.current.delete(notification.id);
        if (!notification.is_read) setNotificationUnreadCount((count) => Math.max(0, count - 1));
      }, 180);
    } catch (error) {
      dismissingNotificationIdsRef.current.delete(notification.id);
      notify(getErrorMessage(error), "error");
    }
  }

  async function openNotification(notification) {
    await markNotificationRead(notification);
    setNotificationPopups((current) => current.filter((item) => item.id !== notification.id));
    setNotificationTarget({ type: notification.event_type, id: notification.related_id });
    const destination = { order: "orders", bill: "bills", service_request: "service", reservation: "reservations" };
    setSection(destination[notification.event_type] || "service");
  }

  function updateNotificationSound(enabled) {
    setNotificationSoundEnabled(enabled);
    localStorage.setItem(`e-meza-notification-sound:${profile.user.id}`, String(enabled));
    setNotificationSoundBlocked(false);
  }

  async function testNotificationSound(type) {
    try {
      await playNotificationSound(type);
      setNotificationSoundBlocked(false);
      notify("Notification sound is ready.");
    } catch {
      setNotificationSoundBlocked(true);
      notify("Your browser blocked audio. Use the test button after interacting with the page to allow sound.", "error");
    }
  }

  if (authLoading) return <div className="full-page-loading"><LoadingState label="Opening your workspace" /></div>;
  if (!profile) {
    return <AdminAuth theme={theme} toggleTheme={toggleTheme} notify={notify} onAuthenticated={(data) => {
      sessionStorage.setItem("dd-admin-token", data.token);
      setToken(data.token);
    }} />;
  }

  if (profile.user.role === "developer_admin") {
    return <PlatformDashboard profile={profile} theme={theme} toggleTheme={toggleTheme} signOut={signOut} notify={notify} />;
  }

  const isAdmin = profile.user.role === "restaurant_admin";
  const isStaff = profile.user.role === "staff" || isAdmin;
  const activeSection = section === "staff" && !isAdmin ? "overview" : section;
  const visibleNavigation = navigation.filter((item) => (item.staffOnly || (isAdmin && item.adminOnly)));
  const commonProps = {
    refreshKey: useReloadOnLiveEvent(refreshKey), notify, profile, isStaff,
    notificationTarget, clearNotificationTarget,
  };

  function renderSection() {
    switch (activeSection) {
      case "staff": return <StaffManagementPage notify={notify} />;
      case "orders": return <OrdersPage {...commonProps} />;
      case "kitchen": return <KitchenPage refreshKey={commonProps.refreshKey} notify={notify} />;
      case "reservations": return <AdminReservationsPage {...commonProps} notify={notify} />;
      case "customers": return <CustomersPage refreshKey={commonProps.refreshKey} notify={notify} profile={profile} />;
      case "tables": return <TablesPage {...commonProps} />;
      case "menu": return <MenuPage {...commonProps} />;
      case "bills": return <BillsPage {...commonProps} />;
      case "service": return <ServicePage {...commonProps} />;
      case "notifications": return <NotificationCenter
        notifications={notifications}
        unreadCount={notificationUnreadCount}
        currency={profile.restaurant.currency}
        filter={notificationFilter}
        loading={notificationLoading}
        hasMore={notificationHasMore}
        onFilterChange={(filter) => { setNotificationFilter(filter); loadNotifications({ filter }); }}
        onLoadMore={() => loadNotifications({ filter: notificationFilter, offset: notifications.length, append: true })}
        onMarkRead={markNotificationRead}
        onMarkAllRead={markAllNotificationsRead}
        onDismiss={dismissNotification}
        onOpen={openNotification}
        dismissingIds={dismissingNotificationIds}
      />;
      case "reviews": return <ReviewsPage {...commonProps} />;
      case "reports": return <ReportsPage {...commonProps} />;
      case "settings": return <SettingsPage
        {...commonProps}
        isAdmin={isAdmin}
        onProfileUpdate={setProfile}
        notificationSoundEnabled={notificationSoundEnabled}
        notificationSoundBlocked={notificationSoundBlocked}
        onNotificationSoundChange={updateNotificationSound}
        onTestNotificationSound={testNotificationSound}
      />;
      default: return <OverviewPage {...commonProps} goTo={setSection} />;
    }
  }

  return (
    <div className="admin-shell">
      <aside className={`admin-sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand">
          <Brand />
          <span className="workspace-label">{profile.restaurant.name} WORKSPACE</span>
        </div>
        <div className="restaurant-switcher">
          <span className="restaurant-avatar"><Store size={17} /></span>
          <span className="restaurant-switch-text"><strong>{profile.restaurant.name}</strong><small>{isStaff ? profile.restaurant.address || "Your restaurant" : "Staff administration"}</small></span>
          <ChevronDown size={15} className="muted" />
        </div>
        <nav className="side-nav" aria-label="Dashboard navigation">
          <span className="nav-caption">{profile.restaurant.name.toUpperCase()} WORKSPACE</span>
          {visibleNavigation.map(({ id, label, icon: Icon }) => (
            <button type="button" className={`nav-link ${activeSection === id ? "active" : ""}`} key={id}
              onClick={() => { setSection(id); setMobileNav(false); }}>
              <Icon size={17} strokeWidth={1.8} /><span>{label}</span>
              {id === "notifications" && notificationUnreadCount > 0 && <span className="notification-nav-count">{notificationUnreadCount > 99 ? "99+" : notificationUnreadCount}</span>}
              {id === "orders" && <span className="nav-pulse" aria-label="Live updates enabled" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <AdminInstall />
          <div className="sidebar-help"><span className="help-mark">?</span><div><strong>Need a hand?</strong><small>Your team is here to help.</small></div><ArrowRight size={15} /></div>
          <div className="profile-menu">
            <span className="user-avatar">{profile.user.name?.slice(0, 1).toUpperCase()}</span>
            <span className="user-meta"><strong>{profile.user.name}</strong><small>{isAdmin ? "Restaurant administrator" : "Restaurant staff"}</small></span>
            <button type="button" className="icon-button" aria-label="Sign out" onClick={signOut}><LogOut size={17} /></button>
          </div>
        </div>
      </aside>

      <main className="admin-main" id="main-content">
        <header className="admin-topbar">
          <button type="button" className="mobile-menu-button" onClick={() => setMobileNav((open) => !open)} aria-label="Toggle navigation">
            {mobileNav ? <X size={20} /> : <MoreHorizontal size={20} />}
          </button>
          <div className="breadcrumbs"><span>{profile.restaurant.name} Workspace</span><span className="crumb-slash">/</span><strong>{navigation.find((item) => item.id === activeSection)?.label}</strong></div>
          <div className="topbar-actions">
            {isStaff && <span className="live-indicator"><i /> Live</span>}
            {isStaff && <Link to="/" className="topbar-link">Customer view <ArrowRight size={14} /></Link>}
            <button type="button" className="icon-button theme-inline" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}>
              {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button type="button" className="topbar-signout" onClick={signOut}><LogOut size={15} /> Sign out</button>
          </div>
        </header>
        <div className="admin-content"><OfflineNotice />{renderSection()}</div>
        <footer className="admin-footer">
          <span>{profile.restaurant.name} workspace · © 2026 E-Meza</span>
          <nav aria-label="Workspace footer links">
            <Link to="/">Customer view</Link>
            <button type="button" onClick={signOut}>Sign out</button>
          </nav>
        </footer>
      </main>
      <NotificationPopups
        notifications={notificationPopups}
        currency={profile.restaurant.currency}
        onOpen={openNotification}
        onDismiss={dismissNotification}
        dismissingIds={dismissingNotificationIds}
      />
      {mobileNav && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    </div>
  );
}

function AdminAuth({ onAuthenticated, notify, theme, toggleTheme }) {
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState("");

  function update(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
    setError("");
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post("/auth/login", form);
      onAuthenticated(data);
      notify(`Welcome back, ${data.user.name.split(" ")[0]}.`);
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-art">
        <Brand light />
        <div className="auth-art-content">
          <span className="eyebrow eyebrow-light">A BETTER KIND OF SERVICE</span>
          <h1>Good food.<br />Thoughtful service.<br /><em>All in one place.</em></h1>
          <p>Make every table feel taken care of, from the first order to the last bite.</p>
        </div>
        <div className="auth-art-footer"><span>Built for the way you host.</span><span>01 — 04</span></div>
      </div>
      <div className="auth-panel">
        <div className="auth-panel-top"><span className="auth-mobile-brand"><Brand /></span><span className="secure-label"><ShieldCheck size={15} /> SECURE STAFF ACCESS</span><button type="button" className="icon-button" aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`} onClick={toggleTheme}>{theme === "light" ? <Moon size={16} /> : <Sun size={16} />}</button></div>
        <div className="auth-form-wrap">
          <span className="eyebrow">YOUR RESTAURANT, AT A GLANCE</span>
          <h2>Welcome back</h2>
          <p className="auth-intro">Sign in to pick up right where your team left off.</p>
          {error && <div className="inline-error" role="alert">{error}</div>}
          <form onSubmit={submit} className="auth-form">
            <label>Email address<input type="email" required value={form.email} onChange={(e) => update("email", e.target.value)} placeholder="you@restaurant.com" autoComplete="email" /></label>
            <label>Password<input type="password" required minLength={1} value={form.password} onChange={(e) => update("password", e.target.value)} placeholder="Your password" autoComplete="current-password" /></label>
            <button className="button button-dark auth-submit" disabled={busy}>{busy ? <><span className="button-spinner" /> Signing you in</> : <>Sign in to dashboard <ArrowRight size={16} /></>}</button>
          </form>
          <div className="demo-hint"><strong>Restaurant accounts</strong><span>Contact your Developer Admin to create or activate a restaurant account.</span></div>
        </div>
        <div className="auth-footnote"><span>© 2026 E-Meza</span><span>Private to your restaurant</span></div>
      </div>
    </div>
  );
}

function PlatformDashboard({ profile, theme, toggleTheme, signOut, notify }) {
  const [restaurants, setRestaurants] = useState([]);
  const [retentionHealth, setRetentionHealth] = useState(null);
  const [retentionError, setRetentionError] = useState("");
  const [mobileNav, setMobileNav] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({
    name: "", email: "", phone: "", address: "", currency: "RWF",
    adminName: "", adminEmail: "", adminPassword: "",
  });

  const loadRestaurants = useCallback(async () => {
    try {
      const { data } = await api.get("/platform/restaurants");
      setRestaurants(data);
      setError("");
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadRestaurants(); }, [loadRestaurants]);
  useEffect(() => {
    api.get("/platform/retention")
      .then(({ data }) => { setRetentionHealth(data); setRetentionError(""); })
      .catch((requestError) => setRetentionError(getErrorMessage(requestError)));
  }, []);

  function updateForm(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function startEditing(restaurant) {
    setEditing(restaurant.id);
    setForm({
      name: restaurant.name,
      email: restaurant.email,
      phone: restaurant.phone || "",
      address: restaurant.address || "",
      currency: restaurant.currency || "RWF",
      adminName: "", adminEmail: "", adminPassword: "",
    });
  }

  async function saveRestaurant(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (editing) {
        const { name, email, phone, address, currency } = form;
        await api.patch(`/platform/restaurants/${editing}`, { name, email, phone, address, currency });
        notify("Restaurant details updated.");
        setEditing(null);
      } else {
        const { data } = await api.post("/platform/restaurants", form);
        notify(`${data.name} and its administrator account were created.`);
        setForm({ name: "", email: "", phone: "", address: "", currency: "RWF", adminName: "", adminEmail: "", adminPassword: "" });
      }
      await loadRestaurants();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setBusy(false);
    }
  }

  async function toggleRestaurant(restaurant) {
    const active = !Boolean(restaurant.active);
    if (!active && !window.confirm(`Deactivate ${restaurant.name}? Its restaurant accounts will no longer be able to sign in.`)) return;
    try {
      await api.patch(`/platform/restaurants/${restaurant.id}`, { active });
      notify(`${restaurant.name} is now ${active ? "active" : "inactive"}.`);
      await loadRestaurants();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    }
  }

  async function toggleRestaurantAdmin(restaurant) {
    const active = !Boolean(restaurant.admin_active);
    if (!active && !window.confirm(`Disable all restaurant administrator accounts for ${restaurant.name}? Staff access will not be changed.`)) return;
    try {
      await api.patch(`/platform/restaurants/${restaurant.id}`, { adminActive: active });
      notify(`${restaurant.name} administrator access is now ${active ? "enabled" : "disabled"}.`);
      await loadRestaurants();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    }
  }

  const activeCount = restaurants.filter((restaurant) => Boolean(restaurant.active)).length;
  const accountCount = restaurants.reduce((total, restaurant) => total + Number(restaurant.user_count || 0), 0);

  return (
    <div className="admin-shell">
      <aside className={`admin-sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand"><Brand /><span className="workspace-label">PLATFORM</span></div>
        <div className="restaurant-switcher"><span className="restaurant-avatar"><ShieldCheck size={17} /></span><span className="restaurant-switch-text"><strong>E-Meza Platform</strong><small>Developer administration</small></span></div>
        <nav className="side-nav" aria-label="Platform navigation"><span className="nav-caption">PLATFORM</span><span className="nav-link active"><Store size={17} /><span>Restaurants</span></span></nav>
        <div className="sidebar-bottom"><AdminInstall /><div className="profile-menu"><span className="user-avatar">{profile.user.name?.slice(0, 1).toUpperCase()}</span><span className="user-meta"><strong>{profile.user.name}</strong><small>Developer Admin</small></span><button type="button" className="icon-button" aria-label="Sign out" onClick={signOut}><LogOut size={17} /></button></div></div>
      </aside>
      <main className="admin-main" id="main-content">
        <header className="admin-topbar"><button type="button" className="mobile-menu-button" onClick={() => setMobileNav((open) => !open)} aria-label="Toggle navigation">{mobileNav ? <X size={20} /> : <MoreHorizontal size={20} />}</button><div className="breadcrumbs"><span>E-Meza Platform</span><span className="crumb-slash">/</span><strong>Restaurants</strong></div><div className="topbar-actions"><button type="button" className="icon-button theme-inline" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}>{theme === "light" ? <Moon size={16} /> : <Sun size={16} />}</button><button type="button" className="topbar-signout" onClick={signOut}><LogOut size={15} /> Sign out</button></div></header>
        <div className="admin-content">
          <OfflineNotice />
          <div className="page-section">
            <SectionTitle eyebrow="DEVELOPER ADMINISTRATION" title="Restaurant workspaces" description="Create restaurant accounts, manage workspace details, and control platform access." />
            <div className="metric-grid">
              <MetricCard label="Total restaurants" value={restaurants.length} note="Workspaces on E-Meza" icon={Store} />
              <MetricCard label="Active restaurants" value={activeCount} note="Currently available" icon={CheckCheck} tone="tone-green" />
              <MetricCard label="Restaurant accounts" value={accountCount} note="Admins and staff" icon={Users} tone="tone-blue" />
            </div>
            <div className="settings-grid">
              <section className="panel settings-panel">
                <div className="panel-heading"><div><span className="eyebrow">PLATFORM ACCESS</span><h2>{editing ? "Edit restaurant" : "Create a restaurant"}</h2></div>{editing && <button className="text-button" type="button" onClick={() => setEditing(null)}>Cancel edit</button>}</div>
                {error && <div className="inline-error" role="alert">{error}</div>}
                <form className="modal-form" onSubmit={saveRestaurant}>
                  <label>Restaurant name<input required minLength={2} maxLength={120} value={form.name} onChange={(event) => updateForm("name", event.target.value)} /></label>
                  <label>Contact email<input type="email" required maxLength={190} value={form.email} onChange={(event) => updateForm("email", event.target.value)} /></label>
                  <div className="form-grid-two"><label>Phone<input maxLength={40} value={form.phone} onChange={(event) => updateForm("phone", event.target.value)} /></label><label>Currency<select value={form.currency} onChange={(event) => updateForm("currency", event.target.value)}>{["RWF", "USD", "EUR", "GBP", "KES", "UGX", "TZS"].map((currency) => <option key={currency}>{currency}</option>)}</select></label></div>
                  <label>Address<input maxLength={255} value={form.address} onChange={(event) => updateForm("address", event.target.value)} /></label>
                  {!editing && <>
                    <span className="eyebrow">INITIAL RESTAURANT ADMINISTRATOR</span>
                    <label>Administrator name<input required minLength={2} maxLength={120} autoComplete="name" value={form.adminName} onChange={(event) => updateForm("adminName", event.target.value)} /></label>
                    <label>Administrator email<input type="email" required maxLength={190} autoComplete="email" value={form.adminEmail} onChange={(event) => updateForm("adminEmail", event.target.value)} /></label>
                    <label>Temporary password<input type="password" required minLength={10} maxLength={100} autoComplete="new-password" value={form.adminPassword} onChange={(event) => updateForm("adminPassword", event.target.value)} /></label>
                  </>}
                  <button className="button button-dark" disabled={busy}>{busy ? "Saving…" : editing ? "Save restaurant details" : "Create restaurant workspace"} <ArrowRight size={15} /></button>
                </form>
              </section>
              <section className="panel settings-panel platform-list-panel">
                <div className="panel-heading"><div><span className="eyebrow">ALL WORKSPACES</span><h2>Restaurants</h2></div><button type="button" className="icon-button" onClick={loadRestaurants} aria-label="Refresh restaurant list"><RefreshCw size={16} /></button></div>
                {loading ? <LoadingState label="Loading restaurants" /> : restaurants.length ? <div className="platform-restaurant-list">{restaurants.map((restaurant) => (
                  <article className="platform-restaurant-card" key={restaurant.id}>
                    <div className="platform-restaurant-heading"><div><strong>{restaurant.name}</strong><small>{restaurant.email}</small></div><span className={`availability availability-${restaurant.active ? "available" : "unavailable"}`}>{restaurant.active ? "Active" : "Inactive"}</span></div>
                    <p>{restaurant.admin_name ? `${restaurant.admin_name} · ${restaurant.admin_email}` : "No restaurant administrator assigned"}<br />{restaurant.user_count} restaurant account{Number(restaurant.user_count) === 1 ? "" : "s"} · {restaurant.currency}{restaurant.admin_email && <><br />Administrator access: {restaurant.admin_active ? "enabled" : "disabled"}</>}</p>
                    <div className="platform-restaurant-actions"><button className="text-button" type="button" onClick={() => startEditing(restaurant)}><Pencil size={14} /> Edit details</button>{restaurant.admin_email && <button className="text-button" type="button" onClick={() => toggleRestaurantAdmin(restaurant)}>{restaurant.admin_active ? "Disable admin sign-in" : "Enable admin sign-in"}</button>}<button className="text-button" type="button" onClick={() => toggleRestaurant(restaurant)}>{restaurant.active ? "Deactivate" : "Activate"}</button></div>
                  </article>
                ))}</div> : <EmptyState title="No restaurants yet" description="Create the first restaurant workspace using the form." />}
              </section>
            </div>
            <section className="panel settings-panel platform-retention-panel">
              <div className="panel-heading"><div><span className="eyebrow">PLATFORM HEALTH</span><h2>Automatic retention jobs</h2></div><button type="button" className="icon-button" aria-label="Refresh retention job health" onClick={() => api.get("/platform/retention").then(({ data }) => { setRetentionHealth(data); setRetentionError(""); }).catch((requestError) => setRetentionError(getErrorMessage(requestError)))}><RefreshCw size={16} /></button></div>
              {retentionError && <div className="inline-error" role="alert">{retentionError}</div>}
              {retentionHealth?.runs?.length ? <>
                <div className={`retention-job-status ${retentionHealth.runs[0].status === "failed" ? "retention-job-failed" : ""}`}>
                  <Activity size={16} /><span><strong>Latest run: {titleCase(retentionHealth.runs[0].status)}</strong><small>{formatDate(retentionHealth.runs[0].finished_at || retentionHealth.runs[0].started_at)} · {retentionHealth.runs[0].categories_processed} active policy checks</small></span>
                  {retentionHealth.runs[0].error_message && <small>{retentionHealth.runs[0].error_message}</small>}
                </div>
                <div className="retention-history-list">{retentionHealth.history.slice(0, 20).map((entry) => <article className="retention-history-row" key={entry.id}>
                  <div><strong>{entry.restaurant_name} · {titleCase(entry.category.replaceAll("_", " "))}</strong><small>{formatDate(entry.created_at)} · {entry.retention_days ? `${entry.retention_days} day policy` : "No duration"}</small></div>
                  <span className={`availability availability-${entry.status === "success" ? "available" : "unavailable"}`}>{titleCase(entry.status)}</span>
                  <span>{entry.records_deleted} deleted{entry.records_archived ? ` · ${entry.records_archived} archived` : ""}</span>
                </article>)}</div>
              </> : retentionError ? null : <EmptyState icon={Clock3} title="No retention jobs recorded" description="The background job health and restaurant deletion history will appear here after the API starts." />}
            </section>
          </div>
        </div>
        <footer className="admin-footer">
          <span>E-Meza platform · © 2026 E-Meza</span>
          <nav aria-label="Workspace footer links">
            <Link to="/">Customer view</Link>
            <button type="button" onClick={signOut}>Sign out</button>
          </nav>
        </footer>
      </main>
      {mobileNav && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    </div>
  );
}

function notificationPresentation(notification, currency) {
  const payload = notification.payload || {};
  const items = (payload.items || []).map((item) => `${item.quantity} ${item.name}`).join(", ");
  const orderNumbers = (payload.orderNumbers || []).join(", ");
  const definitions = {
    order: {
      title: "New order received",
      description: `Table ${payload.tableNumber} · ${items || "Order details"} · ${formatMoney(payload.total, payload.currency || currency)}`,
      action: "View order",
      icon: ShoppingBag,
    },
    service_request: {
      title: "New service request",
      description: `Table ${payload.tableNumber} · ${titleCase(payload.requestType || "assistance")}${payload.description ? ` · ${payload.description}` : ""}`,
      action: "View request",
      icon: Bell,
    },
    bill: {
      title: "Bill requested",
      description: `Table ${payload.tableNumber}${orderNumbers ? ` · Order ${orderNumbers}` : ""} · ${formatMoney(payload.total, payload.currency || currency)}`,
      action: "View bill",
      icon: CircleDollarSign,
    },
    reservation: {
      title: "New reservation request",
      description: `${payload.customerName || "Guest"} · ${payload.partySize || 1} guest${Number(payload.partySize) === 1 ? "" : "s"} · ${payload.date ? formatDate(`${payload.date}T${payload.time || "00:00"}`) : "date to confirm"}${payload.phone ? ` · ${payload.phone}` : ""}${payload.notes ? ` · “${payload.notes}”` : ""}`,
      action: "View reservation",
      icon: CalendarDays,
    },
  };
  return definitions[notification.event_type] || {
    title: "Restaurant notification",
    description: "A customer action needs your attention.",
    action: "View",
    icon: Bell,
  };
}

function NotificationCard({ notification, currency, onOpen, onDismiss, onRead, popup = false, dismissing = false }) {
  const { title, description, action, icon: Icon } = notificationPresentation(notification, currency);
  return (
    <article className={`notification-card notification-${notification.event_type}${notification.is_read ? " notification-read" : ""}${popup ? " notification-popup-card" : ""}${dismissing ? " notification-dismissing" : ""}`} role={popup ? "alert" : undefined}>
      <span className="notification-icon"><Icon size={18} /></span>
      <div className="notification-card-content">
        <div className="notification-card-heading"><strong>{title}</strong>{!notification.is_read && <span className="notification-unread-dot" aria-label="Unread" />}</div>
        <p>{description}</p>
        <time dateTime={new Date(notification.created_at).toISOString()}>{formatDate(notification.created_at)}</time>
        <div className="notification-card-actions">
          <button type="button" className="text-button" onClick={() => onOpen(notification)}>{action} <ArrowRight size={14} /></button>
          {!popup && !notification.is_read && <button type="button" className="text-button" onClick={() => onRead(notification)}><Check size={14} /> Mark read</button>}
        </div>
      </div>
      <button type="button" className="notification-dismiss" aria-label="Dismiss notification" onClick={() => onDismiss(notification)}><X size={15} /></button>
    </article>
  );
}

function NotificationPopups({ notifications, currency, onOpen, onDismiss, dismissingIds }) {
  if (!notifications.length) return null;
  return (
    <div className="notification-popups" aria-live="assertive" aria-relevant="additions">
      {notifications.map((notification) => <NotificationCard
        key={notification.id}
        notification={notification}
        currency={currency}
        popup
        onOpen={onOpen}
        onDismiss={onDismiss}
        dismissing={dismissingIds.includes(notification.id)}
      />)}
    </div>
  );
}

function NotificationCenter({ notifications, unreadCount, currency, filter, loading, hasMore, onFilterChange, onLoadMore, onMarkRead, onMarkAllRead, onDismiss, onOpen, dismissingIds }) {
  return (
    <div className="page-section">
      <SectionTitle
        eyebrow="YOUR RESTAURANT, IN REAL TIME"
        title="Notifications"
        description="Customer orders, service requests, bill requests and reservations stay here even if you are offline or move to another section."
        action={unreadCount > 0 && <button type="button" className="button button-outline" onClick={onMarkAllRead}><CheckCheck size={15} /> Mark all read</button>}
      />
      <div className="notification-center-toolbar">
        <div className="notification-filter" role="group" aria-label="Filter notifications">
          <button type="button" className={filter === "all" ? "active" : ""} onClick={() => onFilterChange("all")}>All notifications</button>
          <button type="button" className={filter === "unread" ? "active" : ""} onClick={() => onFilterChange("unread")}>Unread <span>{unreadCount}</span></button>
        </div>
        <span className="notification-unread-summary">{unreadCount} unread</span>
      </div>
      {loading && !notifications.length ? <LoadingState label="Loading notifications" /> : notifications.length ? (
        <div className="notification-center-list">
          {notifications.map((notification) => <NotificationCard
            key={notification.id}
            notification={notification}
            currency={currency}
            onOpen={onOpen}
            onDismiss={onDismiss}
            onRead={onMarkRead}
            dismissing={dismissingIds.includes(notification.id)}
          />)}
        </div>
      ) : <EmptyState icon={Bell} title={filter === "unread" ? "You’re all caught up" : "No notifications yet"} description={filter === "unread" ? "New customer activity will show here as it arrives." : "New orders, service requests, bill requests and reservations will be saved here automatically."} />}
      {hasMore && <div className="notification-load-more"><button type="button" className="button button-outline" onClick={onLoadMore} disabled={loading}>Load older notifications</button></div>}
    </div>
  );
}

function MetricCard({ label, value, note, icon: Icon, tone = "" }) {
  return (
    <div className="metric-card">
      <div className={`metric-icon ${tone}`}><Icon size={18} strokeWidth={1.8} /></div>
      <span className="metric-label">{label}</span>
      <strong className="metric-value">{value}</strong>
      <span className="metric-note">{note}</span>
    </div>
  );
}

function OverviewPage({ refreshKey, notify, profile, goTo }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.get("/admin/overview").then(({ data: value }) => {
      if (active) { setData(value); setError(""); }
    }).catch((requestError) => { if (active) setError(getErrorMessage(requestError)); });
    return () => { active = false; };
  }, [refreshKey]);
  if (!data && !error) return <LoadingState label="Gathering today’s numbers" />;
  const orders = data?.orders || {};
  const bills = data?.bills || {};
  const sales = data?.sales || {};
  const ratings = data?.ratings || {};
  return (
    <div className="page-section">
      <SectionTitle eyebrow={`${new Intl.DateTimeFormat("en", { weekday: "long" }).format(new Date()).toUpperCase()}, ${profile.restaurant.name.toUpperCase()}`} title={`Hello, ${profile.restaurant.name}`} description="Here’s what’s happening across your tables today." action={<button className="button button-outline" onClick={() => goTo("reports")}><FileText size={15} /> View reports</button>} />
      {error && <div className="inline-error">{error}</div>}
      <div className="metric-grid">
        <MetricCard label="Orders today" value={orders.total_orders || 0} note={`${orders.pending_orders || 0} waiting for a look`} icon={ShoppingBag} />
        <MetricCard label="Orders in progress" value={orders.in_progress_orders || 0} note="Pending, accepted, or underway" icon={ClipboardList} />
        <MetricCard label="In the kitchen" value={orders.preparing_orders || 0} note="Currently being prepared" icon={ChefHat} tone="tone-green" />
        <MetricCard label="Served today" value={orders.completed_orders || 0} note="Completed orders" icon={CheckCheck} tone="tone-blue" />
        <MetricCard label="Bills to settle" value={bills.outstanding_count || 0} note={formatMoney(bills.outstanding_total, profile.restaurant.currency)} icon={CircleDollarSign} tone="tone-amber" />
        <MetricCard label="Sales today" value={formatMoney(sales.total_sales, profile.restaurant.currency)} note={`${sales.paid_bills || 0} paid bills`} icon={Activity} tone="tone-blue" />
      </div>
      <div className="overview-grid">
        <section className="panel">
          <div className="panel-heading"><div><span className="eyebrow">KEEP THINGS MOVING</span><h2>Orders in progress</h2></div><button className="text-button" onClick={() => goTo("orders")}>All orders <ArrowRight size={14} /></button></div>
          {data?.latestOrders?.length ? <div className="compact-order-list">{data.latestOrders.map((order) => <div className="compact-order" key={order.id}>
            <span className={`order-symbol ${order.status}`}><ShoppingBag size={15} /></span>
            <span className="compact-order-main"><strong>{order.order_number}</strong><small>Table {order.table_number} · {formatTime(order.created_at)}</small></span>
            <span className={`status-pill status-${order.status}`}>{order.status}</span>
            <span className="compact-order-total">{formatMoney(order.total, profile.restaurant.currency)}</span>
          </div>)}</div> : <EmptyState icon={ClipboardList} title="Your queue is clear" description="New table orders will appear here as soon as guests place them." />}
        </section>
        <section className="panel rating-panel">
          <div className="panel-heading"><div><span className="eyebrow">GUESTS ARE SAYING</span><h2>How you’re doing</h2></div><button className="icon-button" aria-label="View all reviews" onClick={() => goTo("reviews")}><ArrowRight size={17} /></button></div>
          <div className="rating-summary"><strong>{Number(ratings.average_rating || 0).toFixed(1)}</strong><div><span className="star-row"><Star size={15} fill="currentColor" /> <Star size={15} fill="currentColor" /> <Star size={15} fill="currentColor" /> <Star size={15} fill="currentColor" /> <Star size={15} fill="currentColor" /></span><small>{ratings.review_count || 0} guest reviews</small></div></div>
          <div className="rating-breakdown"><span>Food</span><i><b style={{ width: `${Number(ratings.food_rating || 0) * 20}%` }} /></i><strong>{Number(ratings.food_rating || 0).toFixed(1)}</strong><span>Service</span><i><b style={{ width: `${Number(ratings.service_rating || 0) * 20}%` }} /></i><strong>{Number(ratings.service_rating || 0).toFixed(1)}</strong><span>Accuracy</span><i><b style={{ width: `${Number(ratings.accuracy_rating || 0) * 20}%` }} /></i><strong>{Number(ratings.accuracy_rating || 0).toFixed(1)}</strong><span>Wait</span><i><b style={{ width: `${Number(ratings.waiting_rating || 0) * 20}%` }} /></i><strong>{Number(ratings.waiting_rating || 0).toFixed(1)}</strong></div>
          {data?.recentReviews?.[0] && <div className="recent-quote"><span>“{data.recentReviews[0].comments || "A guest shared a rating without a written note."}”</span><small>{data.recentReviews[0].anonymous ? "Anonymous guest" : data.recentReviews[0].customer_name || "Guest"} · {formatDate(data.recentReviews[0].created_at)}</small></div>}
        </section>
      </div>
      <div className="overview-footer-cards">
        <button className="shortcut-card" onClick={() => goTo("tables")}><span className="shortcut-icon"><Table2 size={18} /></span><span><strong>Set the table</strong><small>Create tables and print QR codes</small></span><ArrowRight size={16} /></button>
        <button className="shortcut-card" onClick={() => goTo("menu")}><span className="shortcut-icon"><ChefHat size={18} /></span><span><strong>Freshen up your menu</strong><small>Update a dish or mark it sold out</small></span><ArrowRight size={16} /></button>
        <button className="shortcut-card" onClick={() => goTo("service")}><span className="shortcut-icon"><Bell size={18} /></span><span><strong>Service requests</strong><small>{data?.pendingServiceRequests || 0} waiting on your team</small></span><ArrowRight size={16} /></button>
      </div>
    </div>
  );
}

function OrdersPage({ refreshKey, notify, profile, notificationTarget, clearNotificationTarget }) {
  const [orders, setOrders] = useState([]);
  const [focusedOrder, setFocusedOrder] = useState(null);
  const [filters, setFilters] = useState({ status: "", table: "", number: "", date: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const query = useMemo(() => Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), [filters]);
  const load = useCallback(async () => {
    setLoading(true);
    try { const { data } = await api.get("/admin/orders", { params: query }); setOrders(data); setError(""); }
    catch (requestError) { setError(getErrorMessage(requestError)); }
    finally { setLoading(false); }
  }, [query]);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => {
    if (notificationTarget?.type !== "order") return undefined;
    let active = true;
    api.get(`/admin/orders/${notificationTarget.id}`).then(({ data }) => {
      if (!active) return;
      setFocusedOrder(data);
      clearNotificationTarget();
    }).catch((error) => {
      if (active) notify(getErrorMessage(error), "error");
      clearNotificationTarget();
    });
    return () => { active = false; };
  }, [notificationTarget?.id, notificationTarget?.type, clearNotificationTarget, notify]);
  const visibleOrders = focusedOrder && !orders.some((order) => order.id === focusedOrder.id)
    ? [focusedOrder, ...orders]
    : orders;
  useEffect(() => {
    if (!focusedOrder) return;
    document.querySelector(`[data-order-id="${focusedOrder.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusedOrder, visibleOrders.length]);

  async function updateStatus(order, status) {
    if (status === "cancelled" && !window.confirm(`Cancel order ${order.order_number}? This cannot be undone.`)) return;
    try {
      await api.patch(`/admin/orders/${order.id}/status`, { status });
      notify(`Order ${order.order_number} marked ${status}.`);
      load();
    } catch (requestError) { notify(getErrorMessage(requestError), "error"); }
  }

  async function deleteOrder(order) {
    if (!window.confirm(`Permanently remove cancelled order ${order.order_number}? Orders tied to a bill cannot be deleted.`)) return;
    try {
      await api.delete(`/admin/orders/${order.id}`);
      notify(`Cancelled order ${order.order_number} deleted.`);
      load();
    } catch (requestError) { notify(getErrorMessage(requestError), "error"); }
  }

  return (
    <div className="page-section">
      <SectionTitle eyebrow="THE KITCHEN QUEUE" title="Orders" description="A live look at what your guests are waiting for." action={<span className="live-indicator"><i /> Live updates on</span>} />
      <div className="filter-bar">
        <label className="filter-search"><Search size={16} /><input placeholder="Find an order…" value={filters.number} onChange={(e) => setFilters({ ...filters, number: e.target.value })} /></label>
        <label className="filter-field"><span>Status</span><select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">All statuses</option>{["pending", "confirmed", "preparing", "ready", "served", "cancelled"].map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}</select></label>
        <label className="filter-field"><span>Table</span><input placeholder="Any table" value={filters.table} onChange={(e) => setFilters({ ...filters, table: e.target.value })} /></label>
        <label className="filter-field"><span>Date</span><input type="date" value={filters.date} onChange={(e) => setFilters({ ...filters, date: e.target.value })} /></label>
        <button className="icon-button" aria-label="Refresh orders" onClick={load}><RefreshCw size={16} /></button>
      </div>
      {error && <div className="inline-error">{error}</div>}
      {loading && !visibleOrders.length ? <LoadingState label="Loading the kitchen queue" /> : visibleOrders.length ? (
        <div className="order-list">{visibleOrders.map((order) => <article className={`order-card ${order.delayed ? "order-delayed" : ""}${focusedOrder?.id === order.id ? " notification-target-highlight" : ""}`} data-order-id={order.id} key={order.id}>
          <div className="order-card-top">
            <span className="order-number">{order.order_number}<small>Table {order.table_number}</small></span>
            <div className="order-time"><Clock3 size={14} /> {formatTime(order.created_at)}{order.delayed && <span className="delayed-label">Waiting over 10 min</span>}</div>
            <span className={`status-pill status-${order.status}`}>{titleCase(order.status)}</span>
            {order.payment_status === "paid" && <span className="status-pill status-paid">Paid</span>}
            <strong className="order-total">{formatMoney(order.total, profile.restaurant.currency)}</strong>
          </div>
          <div className="order-item-list">{order.items.map((item, index) => <div className="order-line" key={`${order.id}-${index}`}><strong>{item.quantity}×</strong><span>{item.item_name}{item.customization && <small> · {item.customization}</small>}{item.special_instructions && <small className="instruction-note">“{item.special_instructions}”</small>}</span><span>{formatMoney(Number(item.unit_price) * item.quantity, profile.restaurant.currency)}</span></div>)}</div>
          <div className="order-card-bottom"><span>Subtotal {formatMoney(order.subtotal, profile.restaurant.currency)}{Number(order.tax_amount) > 0 && ` · Tax ${formatMoney(order.tax_amount, profile.restaurant.currency)}`}{Number(order.service_charge) > 0 && ` · Service ${formatMoney(order.service_charge, profile.restaurant.currency)}`}</span>
            {(defaultStatuses[order.status].length > 0 || order.status === "cancelled") && <div className="order-actions">
              {defaultStatuses[order.status].filter((status) => status !== "cancelled").map((status, index) => <button key={status} className={`button ${index === 0 ? "button-dark" : "button-outline"} button-small`} onClick={() => updateStatus(order, status)}>{status === "confirmed" ? "Accept order" : status === "preparing" ? "Start preparing" : status === "ready" ? "Mark ready" : "Mark served"}</button>)}
              {defaultStatuses[order.status].includes("cancelled") && <button className="text-button danger-text" onClick={() => updateStatus(order, "cancelled")}>Cancel</button>}
              {order.status === "cancelled" && <button className="text-button danger-text" onClick={() => deleteOrder(order)}><Trash2 size={13} /> Delete</button>}
            </div>}
          </div>
        </article>)}</div>
      ) : <EmptyState icon={ClipboardList} title="No orders match just yet" description={Object.keys(query).length ? "Try broadening your filters, or clear them to see every order." : "When guests place an order from their table, it will land right here."} action={Object.keys(query).length > 0 && <button className="button button-outline button-small" onClick={() => setFilters({ status: "", table: "", number: "", date: "" })}>Clear filters</button>} />}
    </div>
  );
}

function TablesPage({ refreshKey, notify, isStaff }) {
  const [tables, setTables] = useState([]);
  const [tableNumber, setTableNumber] = useState("");
  const [qr, setQr] = useState(null);
  const [qrData, setQrData] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const { data } = await api.get("/admin/tables"); setTables(data); }
    catch (error) { notify(getErrorMessage(error), "error"); }
  }, [notify]);
  useEffect(() => { load(); }, [load, refreshKey]);

  async function addTable(event) {
    event.preventDefault();
    if (!tableNumber.trim()) return;
    setBusy(true);
    try {
      await api.post("/admin/tables", { tableNumber: tableNumber.trim() });
      setTableNumber("");
      notify("Table added. Its unique QR code is ready.");
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setBusy(false); }
  }

  async function showQr(table) {
    const url = `${window.location.origin}/?qr=${encodeURIComponent(table.qr_id)}`;
    try {
      const image = await QRCode.toDataURL(url, { width: 480, margin: 2, color: { dark: "#151513", light: "#ffffff" }, errorCorrectionLevel: "H" });
      setQr({ ...table, url });
      setQrData(image);
    } catch (error) { notify("Could not generate the table QR code.", "error"); }
  }

  async function regenerate(table) {
    if (!window.confirm(`Regenerate the QR code for Table ${table.table_number}? Any previously printed code will stop working.`)) return;
    try {
      const { data } = await api.post(`/admin/tables/${table.id}/regenerate-qr`);
      notify(`A new QR code is ready for Table ${table.table_number}.`);
      const updated = { ...table, qr_id: data.qr_id };
      setTables((current) => current.map((item) => item.id === table.id ? { ...item, qr_id: data.qr_id } : item));
      showQr(updated);
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function toggleActive(table) {
    try {
      await api.patch(`/admin/tables/${table.id}`, { active: !Boolean(table.active) });
      notify(`Table ${table.table_number} ${table.active ? "deactivated" : "activated"}.`);
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function deleteTable(table) {
    if (!window.confirm(`Delete Table ${table.table_number}? This table has no visit history.`)) return;
    try {
      await api.delete(`/admin/tables/${table.id}`);
      notify(`Table ${table.table_number} deleted.`);
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function rename(table) {
    const name = window.prompt("Table number", table.table_number);
    if (!name?.trim() || name.trim() === table.table_number) return;
    try {
      await api.patch(`/admin/tables/${table.id}`, { tableNumber: name.trim() });
      notify("Table number updated.");
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  return (
    <div className="page-section">
      <SectionTitle eyebrow="YOUR FLOOR, MADE SIMPLE" title="Tables & QR codes" description="Each table gets its own unique link. Guests scan, order, and reach your team without the wait." />
      {isStaff && <section className="panel add-table-panel">
        <div className="add-table-copy"><span className="shortcut-icon"><Plus size={18} /></span><div><strong>Add a table</strong><small>We’ll create a unique QR code as soon as you do.</small></div></div>
        <form className="inline-add-form" onSubmit={addTable}><label className="sr-only" htmlFor="table-number">Table number</label><input id="table-number" placeholder="e.g. 12 or Patio A" value={tableNumber} onChange={(e) => setTableNumber(e.target.value)} maxLength={20} required /><button className="button button-dark" disabled={busy}><Plus size={16} /> Add table</button></form>
      </section>}
      <div className="list-heading"><div><h2>Your tables</h2><span>{tables.length} table{tables.length === 1 ? "" : "s"}</span></div><span className="small-muted">QR codes open your restaurant menu directly</span></div>
      {tables.length ? <div className="table-grid">{tables.map((table) => <article className={`table-card ${!table.active ? "table-inactive" : ""}`} key={table.id}>
        <div className="table-card-top"><span className="table-round-icon"><Table2 size={18} /></span><span className={`status-pill ${table.active ? "status-served" : "status-cancelled"}`}>{table.active ? "Active" : "Inactive"}</span>{isStaff && <button type="button" className="icon-button" aria-label={`Edit Table ${table.table_number}`} onClick={() => rename(table)}><Pencil size={15} /></button>}</div>
        <h3>Table {table.table_number}</h3>
        <p>{table.has_open_session ? "A guest is currently dining" : table.has_history ? "Visit history is preserved" : "Ready for your next guest"}</p>
        <div className="table-card-actions"><button className="button button-dark button-small" onClick={() => showQr(table)} disabled={!table.active}><Download size={14} /> View QR</button>{isStaff && <button className="text-button" onClick={() => regenerate(table)}>Regenerate</button>}</div>
        {isStaff && <div className="table-card-management">{table.has_history
          ? <button className="table-deactivate" onClick={() => toggleActive(table)}>{table.active ? "Deactivate table" : "Activate table"}</button>
          : <button className="table-deactivate danger-text" onClick={() => deleteTable(table)}><Trash2 size={13} /> Delete table</button>}
        </div>}
      </article>)}</div> : <EmptyState icon={Table2} title="No tables yet" description="Add your first table above. A scannable QR code will be created automatically." />}
      {qr && <Modal onClose={() => setQr(null)} title={`Table ${qr.table_number}`} description="Print this QR code and place it somewhere easy for guests to find.">
        <div className="qr-preview"><img src={qrData} alt={`QR code linking guests to Table ${qr.table_number}`} /><strong>Scan to order</strong><span>{qr.url}</span></div>
        <div className="modal-actions"><button className="button button-outline" onClick={() => window.print()}><Printer size={15} /> Print</button><a className="button button-dark" href={qrData} download={`dine-dash-table-${qr.table_number}-qr.png`}><Download size={15} /> Download PNG</a></div>
      </Modal>}
    </div>
  );
}

function MenuPage({ refreshKey, notify, isStaff }) {
  const [categories, setCategories] = useState([]);
  const [items, setItems] = useState([]);
  const [categoryName, setCategoryName] = useState("");
  const [showItemForm, setShowItemForm] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [form, setForm] = useState({ name: "", categoryId: "", description: "", price: "", imageUrl: "", availability: "available", customizationOptions: "" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [categoryResponse, itemResponse] = await Promise.all([api.get("/admin/categories"), api.get("/admin/items")]);
      setCategories(categoryResponse.data);
      setItems(itemResponse.data);
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setLoading(false); }
  }, [notify]);
  useEffect(() => { load(); }, [load, refreshKey]);

  async function addCategory(event) {
    event.preventDefault();
    try {
      const { data } = await api.post("/admin/categories", { name: categoryName.trim(), sortOrder: categories.length + 1 });
      setCategoryName("");
      setCategories((current) => [...current, data]);
      notify("Menu category added.");
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  function openItem(item = null) {
    setEditingItem(item);
    setForm(item ? {
      name: item.name, categoryId: item.category_id, description: item.description || "", price: item.price,
      imageUrl: item.image_url || "", availability: item.availability,
      customizationOptions: (item.customization_options || []).join(", "),
    } : { name: "", categoryId: categories[0]?.id || "", description: "", price: "", imageUrl: "", availability: "available", customizationOptions: "" });
    setShowItemForm(true);
  }

  async function uploadImage(file) {
    if (!file) return;
    const data = new FormData();
    data.append("image", file);
    setUploadingImage(true);
    try {
      const result = await api.post("/admin/upload", data, { headers: { "Content-Type": "multipart/form-data" } });
      setForm((current) => ({ ...current, imageUrl: result.data.imageUrl }));
      notify("Image uploaded.");
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setUploadingImage(false); }
  }

  async function saveItem(event) {
    event.preventDefault();
    if (uploadingImage) return;
    const payload = {
      ...form,
      price: Number(form.price),
      customizationOptions: form.customizationOptions.split(",").map((value) => value.trim()).filter(Boolean),
    };
    try {
      if (editingItem) await api.patch(`/admin/items/${editingItem.id}`, payload);
      else await api.post("/admin/items", payload);
      notify(editingItem ? "Menu item updated. Past orders keep their original price." : "Menu item added to your menu.");
      setShowItemForm(false);
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function deleteItem(item) {
    if (!window.confirm(`Remove ${item.name} from the menu? Past orders will keep their saved item details.`)) return;
    try { await api.delete(`/admin/items/${item.id}`); notify(`${item.name} removed from the menu.`); load(); }
    catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function removeCategory(category) {
    if (!window.confirm(`Delete the ${category.name} category? It must be empty first.`)) return;
    try { await api.delete(`/admin/categories/${category.id}`); notify("Category deleted."); load(); }
    catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function renameCategory(category) {
    const name = window.prompt("Category name", category.name);
    if (!name?.trim() || name.trim() === category.name) return;
    try {
      await api.patch(`/admin/categories/${category.id}`, { name: name.trim() });
      notify("Category updated.");
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  const shownItems = items.filter((item) => !categoryFilter || item.category_id === categoryFilter);
  return (
    <div className="page-section">
      <SectionTitle eyebrow="A LITTLE TASTE OF YOUR PLACE" title="Your menu" description="Keep the menu as fresh as the kitchen. Price changes never rewrite a submitted order." action={isStaff && <button className="button button-dark" onClick={() => openItem()} disabled={!categories.length}><Plus size={16} /> Add a dish</button>} />
      {!categories.length && <div className="notice-banner"><ChefHat size={18} /><span>Start by adding a category, then add your first dish.</span></div>}
      <div className="menu-management">
        <aside className="category-panel panel">
          <div className="panel-heading"><div><span className="eyebrow">ORGANISE</span><h2>Categories</h2></div></div>
          <button className={`category-filter ${categoryFilter === "" ? "selected" : ""}`} onClick={() => setCategoryFilter("")}>All menu items <span>{items.length}</span></button>
          {categories.map((category) => <div className={`category-management-row ${categoryFilter === category.id ? "selected" : ""}`} key={category.id}>
            <button onClick={() => setCategoryFilter(category.id)}>{category.name}<span>{items.filter((item) => item.category_id === category.id).length}</span></button>
            {isStaff && <><button className="icon-button" aria-label={`Rename ${category.name}`} onClick={() => renameCategory(category)}><Pencil size={14} /></button><button className="icon-button" aria-label={`Delete ${category.name}`} onClick={() => removeCategory(category)}><Trash2 size={14} /></button></>}
          </div>)}
          {isStaff && <form className="add-category-form" onSubmit={addCategory}><input aria-label="New category name" value={categoryName} onChange={(e) => setCategoryName(e.target.value)} placeholder="New category…" maxLength={80} required /><button className="button button-outline button-small" aria-label="Add category"><Plus size={15} /></button></form>}
        </aside>
        <div className="menu-items-area">
          <div className="menu-list-heading"><div><h2>{categoryFilter ? categories.find((category) => category.id === categoryFilter)?.name : "All menu items"}</h2><span>{shownItems.length} dish{shownItems.length === 1 ? "" : "es"}</span></div><span className="small-muted">Updates appear on the guest menu</span></div>
          {loading && !items.length ? <LoadingState label="Loading your menu" /> : shownItems.length ? <div className="managed-menu-list">{shownItems.map((item) => <article className="managed-menu-card" key={item.id}>
            {item.image_url ? <img src={assetUrl(item.image_url)} alt="" loading="lazy" /> : <span className="dish-placeholder"><ChefHat size={22} /></span>}
            <div className="managed-menu-info"><strong>{item.name}</strong><small>{item.category_name}</small><p>{item.description}</p><span className={`availability availability-${item.availability}`}>{item.availability === "available" ? "Available" : item.availability === "sold_out" ? "Sold out" : "Temporarily unavailable"}</span></div>
            <strong className="managed-price">{formatMoney(item.price)}</strong>
            {isStaff && <div className="managed-actions"><button className="icon-button" aria-label={`Edit ${item.name}`} onClick={() => openItem(item)}><Pencil size={15} /></button><button className="icon-button" aria-label={`Remove ${item.name}`} onClick={() => deleteItem(item)}><Trash2 size={15} /></button></div>}
          </article>)}</div> : <EmptyState icon={ChefHat} title="A fresh page" description="Add your first dish to give your guests something to look forward to." action={categories.length > 0 && isStaff && <button className="button button-dark button-small" onClick={() => openItem()}><Plus size={14} /> Add a dish</button>} />}
        </div>
      </div>
      {showItemForm && <Modal onClose={() => setShowItemForm(false)} title={editingItem ? "A little menu refresh" : "Add a new dish"} description="Guests see the name, price, photo, and any availability changes right away.">
        <form className="modal-form" onSubmit={saveItem}>
          <label>Dish name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></label>
          <div className="form-grid-two"><label>Category<select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} required>{categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select></label><label>Price<input type="number" step="0.01" min="0" max="99999999" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required /></label></div>
          <label>Description<textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={1500} placeholder="A few lovely words about this dish" /></label>
          <label>Availability<select value={form.availability} onChange={(e) => setForm({ ...form, availability: e.target.value })}><option value="available">Available</option><option value="sold_out">Sold out</option><option value="unavailable">Temporarily unavailable</option></select></label>
          <label>Customization options <span className="optional">Separate with commas</span><input value={form.customizationOptions} onChange={(e) => setForm({ ...form, customizationOptions: e.target.value })} placeholder="No dairy, Extra sauce" /></label>
          <label>Dish image <span className="optional">JPG, PNG or WebP · up to 5 MB</span><div className="upload-row"><input type="text" inputMode="url" autoCapitalize="off" spellCheck="false" value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} placeholder="Paste an image URL or upload one" /><label className={`upload-button ${uploadingImage ? "uploading" : ""}`}><Upload size={15} /> {uploadingImage ? "Uploading…" : "Upload"}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploadingImage} onChange={(e) => { uploadImage(e.target.files?.[0]); e.target.value = ""; }} /></label></div></label>
          <div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setShowItemForm(false)}>Cancel</button><button className="button button-dark" disabled={uploadingImage}>{uploadingImage ? "Uploading image…" : editingItem ? "Save changes" : "Add to menu"} <ArrowRight size={15} /></button></div>
        </form>
      </Modal>}
    </div>
  );
}

function BillsPage({ refreshKey, notify, profile, notificationTarget, clearNotificationTarget }) {
  const [bills, setBills] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const load = useCallback(async () => {
    setLoading(true);
    try { const { data } = await api.get("/admin/bills"); setBills(data); }
    catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setLoading(false); }
  }, [notify]);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => {
    if (notificationTarget?.type !== "bill") return undefined;
    let active = true;
    api.get(`/admin/bills/${notificationTarget.id}`).then(({ data }) => {
      if (!active) return;
      setSelected(data);
      clearNotificationTarget();
    }).catch((error) => {
      if (active) notify(getErrorMessage(error), "error");
      clearNotificationTarget();
    });
    return () => { active = false; };
  }, [notificationTarget?.id, notificationTarget?.type, clearNotificationTarget, notify]);

  async function openBill(bill) {
    try { const { data } = await api.get(`/admin/bills/${bill.id}`); setSelected(data); }
    catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function updateBill(bill, status) {
    const message = status === "paid"
      ? `Confirm that ${paymentMethod} payment of ${formatMoney(bill.total, profile.restaurant.currency)} was received by your team?`
      : status === "unpaid" ? "Mark this bill as unpaid? Payment must still be confirmed separately." : "Issue this bill to the guest?";
    if (!window.confirm(message)) return;
    try {
      await api.patch(`/admin/bills/${bill.id}/status`, { status, ...(status === "paid" ? { paymentMethod } : {}) });
      notify(status === "paid" ? "Payment recorded and verified by your team." : `Bill marked ${status}.`);
      setSelected(null);
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function deleteBill(bill) {
    if (!window.confirm(`Delete this ${titleCase(bill.status)} bill for Table ${bill.table_number}? Bills with payments or a paid status cannot be deleted.`)) return;
    try {
      await api.delete(`/admin/bills/${bill.id}`);
      notify("Unpaid bill deleted.");
      if (selected?.id === bill.id) setSelected(null);
      load();
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  const activeBills = bills.filter((bill) => bill.status !== "paid");
  const paidBills = bills.filter((bill) => bill.status === "paid");
  return (
    <div className="page-section">
      <SectionTitle eyebrow="A CLEAR CHECK, EVERY TIME" title="Billing" description="Review the table’s full order, issue the bill, and confirm payment only after your team verifies it." action={<span className="live-indicator"><i /> Bill requests live</span>} />
      <div className="billing-summary"><div className="billing-summary-item"><span>Waiting for attention</span><strong>{activeBills.length}</strong></div><div className="billing-summary-item"><span>Outstanding total</span><strong>{formatMoney(activeBills.reduce((sum, bill) => sum + Number(bill.total), 0), profile.restaurant.currency)}</strong></div><div className="billing-summary-item"><span>Paid bills</span><strong>{paidBills.length}</strong></div></div>
      {loading && !bills.length ? <LoadingState label="Loading bill requests" /> : activeBills.length ? <div className="bill-list">{activeBills.map((bill) => <article className="bill-card" data-bill-id={bill.id} key={bill.id}>
        <div className="bill-card-main"><span className="bill-symbol"><CircleDollarSign size={19} /></span><div><strong>Table {bill.table_number}</strong><small>Requested {formatDate(bill.requested_at)}</small></div><span className={`status-pill status-${bill.status}`}>{titleCase(bill.status)}</span><strong className="bill-total">{formatMoney(bill.total, profile.restaurant.currency)}</strong></div>
        <div className="bill-actions"><button className="text-button" onClick={() => openBill(bill)}>Review itemised bill <ArrowRight size={14} /></button>{bill.status === "requested" && <button className="button button-outline button-small" onClick={() => updateBill(bill, "issued")}>Mark issued</button>}
          <select className="payment-method-select" aria-label="Payment method" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}><option>Cash</option><option>Card terminal</option><option>Mobile money</option><option>Bank transfer</option></select>
          <button className="button button-dark button-small" onClick={() => updateBill(bill, "paid")}><CheckCheck size={14} /> Confirm paid</button>
          {bill.status !== "unpaid" && <button className="text-button" onClick={() => updateBill(bill, "unpaid")}>Mark unpaid</button>}
          <button className="text-button danger-text" onClick={() => deleteBill(bill)}><Trash2 size={13} /> Delete unpaid bill</button>
        </div>
      </article>)}</div> : <EmptyState icon={TicketCheck} title="No outstanding bills" description="When a guest requests a bill, you’ll find it here with every item from their visit." />}
      {paidBills.length > 0 && <section className="paid-bills-section"><div className="list-heading"><div><h2>Recently settled</h2><span>{paidBills.length} paid bill{paidBills.length === 1 ? "" : "s"}</span></div></div><div className="paid-bill-list">{paidBills.slice(0, 8).map((bill) => <div className="paid-bill-row" data-bill-id={bill.id} key={bill.id}><span>Table {bill.table_number}</span><span>{formatDate(bill.updated_at)}</span><span className="status-pill status-paid">Paid</span><strong>{formatMoney(bill.total, profile.restaurant.currency)}</strong><button className="text-button" onClick={() => openBill(bill)}>View</button></div>)}</div></section>}
      {selected && <Modal onClose={() => setSelected(null)} title={`Table ${selected.table_number} · itemised bill`} description={`Requested ${formatDate(selected.requested_at)}. This dining session includes every non-cancelled order.`}>
        <div className="bill-modal-orders">{selected.orders?.map((order) => <div className="bill-order" key={order.id}><div className="bill-order-heading"><strong>{order.order_number}</strong><span>{formatDate(order.created_at)}</span></div>{order.items.map((item, index) => <div className="bill-order-line" key={`${order.id}-${index}`}><span>{item.quantity} × {item.item_name}</span><strong>{formatMoney(item.quantity * Number(item.unit_price), profile.restaurant.currency)}</strong></div>)}</div>)}</div>
        <div className="bill-total-breakdown"><div><span>Subtotal</span><span>{formatMoney(selected.subtotal, profile.restaurant.currency)}</span></div>{Number(selected.tax_amount) > 0 && <div><span>Tax</span><span>{formatMoney(selected.tax_amount, profile.restaurant.currency)}</span></div>}{Number(selected.service_charge) > 0 && <div><span>Service charge</span><span>{formatMoney(selected.service_charge, profile.restaurant.currency)}</span></div>}{Number(selected.tip_amount) > 0 && <div><span>Optional guest tip</span><span>{formatMoney(selected.tip_amount, profile.restaurant.currency)}</span></div>}<div className="bill-grand-total"><strong>Total due</strong><strong>{formatMoney(selected.total, profile.restaurant.currency)}</strong></div></div>
        {selected.payments?.length > 0 && <div className="payment-history"><strong>Payment record</strong>{selected.payments.map((payment, index) => <span key={index}>{payment.payment_method} · {payment.status} · {formatMoney(payment.amount, profile.restaurant.currency)}</span>)}</div>}
        <div className="modal-actions"><button className="button button-outline" onClick={() => setSelected(null)}>Close</button>{selected.status !== "paid" && <button className="button button-dark" onClick={() => updateBill(selected, "paid")}><CheckCheck size={15} /> Confirm payment</button>}</div>
      </Modal>}
    </div>
  );
}

function ServicePage({ refreshKey, notify, notificationTarget, clearNotificationTarget }) {
  const [requests, setRequests] = useState([]);
  const [focusedRequest, setFocusedRequest] = useState(null);
  const [filter, setFilter] = useState("pending");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try { const { data } = await api.get("/admin/service-requests", { params: filter ? { status: filter } : {} }); setRequests(data); }
    catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setLoading(false); }
  }, [notify, filter]);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => {
    if (notificationTarget?.type !== "service_request") return undefined;
    let active = true;
    api.get(`/admin/service-requests/${notificationTarget.id}`).then(({ data }) => {
      if (!active) return;
      setFocusedRequest(data);
      setFilter("");
      clearNotificationTarget();
    }).catch((error) => {
      if (active) notify(getErrorMessage(error), "error");
      clearNotificationTarget();
    });
    return () => { active = false; };
  }, [notificationTarget?.id, notificationTarget?.type, clearNotificationTarget, notify]);
  const visibleRequests = focusedRequest && !requests.some((request) => request.id === focusedRequest.id)
    ? [focusedRequest, ...requests]
    : requests;
  useEffect(() => {
    if (!focusedRequest) return;
    document.querySelector(`[data-service-request-id="${focusedRequest.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusedRequest, visibleRequests.length]);

  async function markHandled(request) {
    try { await api.patch(`/admin/service-requests/${request.id}`, { status: request.status === "handled" ? "pending" : "handled" }); notify(request.status === "handled" ? "Request reopened." : "Request marked handled."); load(); }
    catch (error) { notify(getErrorMessage(error), "error"); }
  }
  return (
    <div className="page-section">
      <SectionTitle eyebrow="THE LITTLE THINGS MATTER" title="Service requests" description="A quick way for guests to ask for water, cutlery, or a hand from your team." action={<select className="filter-select" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="pending">Needs attention</option><option value="">All requests</option><option value="handled">Handled</option></select>} />
      {loading && !visibleRequests.length ? <LoadingState label="Checking your tables" /> : visibleRequests.length ? <div className="service-list">{visibleRequests.map((request) => <article className={`service-card ${request.status === "pending" ? "service-pending" : ""}${focusedRequest?.id === request.id ? " notification-target-highlight" : ""}`} data-service-request-id={request.id} key={request.id}>
        <span className="service-symbol">{serviceNumber(request.request_type)}</span>
        <div className="service-main"><div><strong>{serviceLabel(request.request_type)}</strong><span className={`status-pill status-${request.status === "handled" ? "served" : "pending"}`}>{titleCase(request.status)}</span></div><small>Table {request.table_number} · {formatDate(request.created_at)}</small>{request.description && <p>“{request.description}”</p>}</div>
        <button className={`button ${request.status === "handled" ? "button-outline" : "button-dark"} button-small`} onClick={() => markHandled(request)}>{request.status === "handled" ? <><RefreshCw size={14} /> Reopen</> : <><Check size={14} /> Mark handled</>}</button>
      </article>)}</div> : <EmptyState icon={Bell} title="Everything taken care of" description={filter === "pending" ? "No guests are waiting for help right now." : "Service requests will show up here when a guest asks."} />}
    </div>
  );
}

function ReviewsPage({ refreshKey, notify }) {
  const [reviews, setReviews] = useState([]);
  const [filters, setFilters] = useState({ rating: "", from: "", to: "" });
  const [responseDrafts, setResponseDrafts] = useState({});
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
      const { data } = await api.get("/admin/reviews", { params });
      setReviews(data);
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setLoading(false); }
  }, [filters, notify]);
  useEffect(() => { load(); }, [load, refreshKey]);

  async function respond(review) {
    const response = responseDrafts[review.id]?.trim();
    if (!response) return;
    try {
      await api.patch(`/admin/reviews/${review.id}/response`, { response });
      notify("Your response is saved.");
      setReviews((current) => current.map((item) => item.id === review.id ? { ...item, admin_response: response } : item));
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  async function deleteReview(review) {
    if (!window.confirm("Delete this review from your restaurant’s feedback and rating statistics?")) return;
    try {
      await api.delete(`/admin/reviews/${review.id}`);
      setReviews((current) => current.filter((item) => item.id !== review.id));
      notify("Review deleted.");
    } catch (error) { notify(getErrorMessage(error), "error"); }
  }

  const average = reviews.length ? reviews.reduce((sum, review) => sum + review.overall_rating, 0) / reviews.length : 0;
  return (
    <div className="page-section">
      <SectionTitle eyebrow="A LITTLE FEEDBACK GOES A LONG WAY" title="Guest reviews" description="Listen closely, respond thoughtfully, and spot the little things you can make better." action={<span className="review-average"><Star size={16} fill="currentColor" /> {average.toFixed(1)} <small>average</small></span>} />
      <div className="review-filters"><label>Rating<select value={filters.rating} onChange={(e) => setFilters({ ...filters, rating: e.target.value })}><option value="">All ratings</option>{[5, 4, 3, 2, 1].map((rating) => <option value={rating} key={rating}>{rating} stars</option>)}</select></label><label>From<input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></label><label>To<input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></label></div>
      {loading && !reviews.length ? <LoadingState label="Reading your reviews" /> : reviews.length ? <div className="review-list">{reviews.map((review) => <article className="review-card" key={review.id}>
        <div className="review-card-head"><div className="review-guest-avatar">{review.anonymous ? "G" : review.customer_name?.slice(0, 1).toUpperCase()}</div><div><strong>{review.anonymous ? "Anonymous guest" : review.customer_name || "Guest"}</strong><small>Table {review.table_number} · {formatDate(review.created_at)}</small></div><div className="review-rating">{Array.from({ length: 5 }, (_, i) => <Star size={15} key={i} fill={i < review.overall_rating ? "currentColor" : "none"} />)}</div><button className="icon-button danger-text" aria-label="Delete review" onClick={() => deleteReview(review)}><Trash2 size={14} /></button></div>
        {review.comments && <p className="review-comment">“{review.comments}”</p>}
        <div className="review-subratings"><span>Food <b>{review.food_rating}/5</b></span><span>Service <b>{review.service_rating}/5</b></span><span>Order accuracy <b>{review.accuracy_rating}/5</b></span><span>Waiting time <b>{review.waiting_rating}/5</b></span></div>
        {review.admin_response ? <div className="admin-response"><strong>Your response</strong><p>{review.admin_response}</p></div> : <div className="review-reply"><label className="sr-only" htmlFor={`reply-${review.id}`}>Write a response to this review</label><input id={`reply-${review.id}`} value={responseDrafts[review.id] || ""} onChange={(e) => setResponseDrafts((current) => ({ ...current, [review.id]: e.target.value }))} placeholder="Write a thoughtful response…" maxLength={2000} /><button className="button button-outline button-small" onClick={() => respond(review)}>Reply <ArrowRight size={14} /></button></div>}
      </article>)}</div> : <EmptyState icon={MessageSquare} title="The table is quiet for now" description="Guest feedback will appear here after a visit is complete." />}
    </div>
  );
}

function ReportsPage({ notify, profile }) {
  const [period, setPeriod] = useState("weekly");
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.get("/admin/reports", { params: { period } }).then(({ data }) => { if (active) { setReport(data); setError(""); } })
      .catch((requestError) => { if (active) setError(getErrorMessage(requestError)); });
    return () => { active = false; };
  }, [period]);
  async function downloadCsv() {
    try {
      const response = await api.get("/admin/reports.csv", { params: { period }, responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url; link.download = `dine-dash-${period}-report.csv`; link.click();
      URL.revokeObjectURL(url);
      notify("Your CSV report is ready.");
    } catch (requestError) { notify(getErrorMessage(requestError), "error"); }
  }
  const maxQuantity = Math.max(1, ...(report?.popularItems || []).map((item) => Number(item.quantity)));
  return (
    <div className="page-section reports-page">
      <SectionTitle eyebrow="A CLEARER VIEW OF YOUR BUSINESS" title="Reports & insights" description="See what’s selling, keep an eye on guest satisfaction, and share the numbers." action={<div className="report-actions"><select className="filter-select" value={period} onChange={(e) => setPeriod(e.target.value)}><option value="daily">Today</option><option value="weekly">Last 7 days</option><option value="monthly">Last 30 days</option></select><button className="button button-outline button-small" onClick={downloadCsv}><ArrowDownToLine size={15} /> Export CSV</button><button className="button button-dark button-small no-print" onClick={() => window.print()}><Printer size={15} /> Save as PDF</button></div>} />
      {error && <div className="inline-error">{error}</div>}
      {!report ? <LoadingState label="Putting your report together" /> : <>
        <div className="metric-grid reports-metrics"><MetricCard label="Total orders" value={report.summary.total_orders || 0} note={titleCase(period)} icon={ShoppingBag} /><MetricCard label="Gross revenue" value={formatMoney(report.summary.gross_revenue, profile.restaurant.currency)} note="Before cancellations" icon={Activity} tone="tone-green" /><MetricCard label="Paid revenue" value={formatMoney(report.payments.paid_revenue, profile.restaurant.currency)} note={`${report.payments.paid_bills || 0} verified payments`} icon={CircleDollarSign} tone="tone-blue" /><MetricCard label="Avg. order value" value={formatMoney(report.summary.average_order_value, profile.restaurant.currency)} note={`${report.summary.cancelled_orders || 0} cancelled orders`} icon={TicketCheck} tone="tone-amber" /></div>
        <div className="reports-grid">
          <section className="panel"><div className="panel-heading"><div><span className="eyebrow">THE CROWD-PLEASERS</span><h2>Popular menu items</h2></div></div>{report.popularItems.length ? <div className="popular-list">{report.popularItems.map((item, index) => <div className="popular-item" key={`${item.item_name}-${index}`}><span className="popular-rank">{String(index + 1).padStart(2, "0")}</span><div className="popular-info"><div><strong>{item.item_name}</strong><span>{item.quantity} ordered</span></div><i><b style={{ width: `${Number(item.quantity) / maxQuantity * 100}%` }} /></i></div><strong>{formatMoney(item.revenue, profile.restaurant.currency)}</strong></div>)}</div> : <EmptyState icon={ChefHat} title="No orders yet" description="Popular dishes appear once guests start ordering." />}</section>
          <section className="panel"><div className="panel-heading"><div><span className="eyebrow">YOUR GUESTS, OVER TIME</span><h2>Satisfaction trend</h2></div></div>{report.satisfaction.length ? <div className="satisfaction-list">{report.satisfaction.map((day) => <div key={day.date}><span>{new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day.date}T00:00:00Z`))}</span><i><b style={{ width: `${Number(day.average_rating) * 20}%` }} /></i><strong><Star size={13} fill="currentColor" /> {Number(day.average_rating).toFixed(1)}</strong><small>{day.review_count}</small></div>)}</div> : <EmptyState icon={Star} title="No reviews in this period" description="Guest satisfaction trends will appear after feedback comes in." />}</section>
          <section className="panel"><div className="panel-heading"><div><span className="eyebrow">TABLE VISITS</span><h2>Customer activity</h2></div></div>{report.customerActivity.length ? <div className="status-report-row">{report.customerActivity.map((day) => <div key={day.date}><span>{new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day.date}T00:00:00Z`))}</span><strong>{day.visits} visits</strong></div>)}</div> : <EmptyState icon={Users} title="No visits in this period" description="Table visits from your restaurant’s QR codes will appear here." />}</section>
          <section className="panel"><div className="panel-heading"><div><span className="eyebrow">GUEST ASSISTANCE</span><h2>Service requests</h2></div></div>{report.serviceRequests.length ? <div className="status-report-row">{report.serviceRequests.map((row) => <div key={`${row.request_type}-${row.status}`}><span>{titleCase(row.request_type)} · {titleCase(row.status)}</span><strong>{row.count}</strong></div>)}</div> : <EmptyState icon={Bell} title="No service requests" description="Guest assistance requests for this period will appear here." />}</section>
        </div>
        <section className="panel order-status-report"><div className="panel-heading"><div><span className="eyebrow">THE FULL PICTURE</span><h2>Orders by status</h2></div></div><div className="status-report-row">{report.ordersByStatus.length ? report.ordersByStatus.map((row) => <div key={row.status}><span className={`status-dot status-${row.status}`} /><span>{titleCase(row.status)}</span><strong>{row.count}</strong></div>) : <p>No order activity for this period yet.</p>}</div><div className="bill-payment-summary"><strong>Bills by payment status</strong>{report.billsByPaymentStatus.length ? report.billsByPaymentStatus.map((row) => <span key={row.payment_status}>{titleCase(row.payment_status)} <b>{row.count} · {formatMoney(row.total, profile.restaurant.currency)}</b></span>) : <span>No bills in this period yet.</span>}</div></section>
      </>}
    </div>
  );
}

function SettingsPage({
  profile, notify, onProfileUpdate, isAdmin, notificationSoundEnabled,
  notificationSoundBlocked, onNotificationSoundChange, onTestNotificationSound,
}) {
  const [form, setForm] = useState({
    name: profile.restaurant.name,
    phone: profile.restaurant.phone || "",
    address: profile.restaurant.address || "",
    currency: profile.restaurant.currency || "RWF",
    taxPercent: Number(profile.restaurant.settings?.taxPercent || 0),
    serviceChargePercent: Number(profile.restaurant.settings?.serviceChargePercent || 0),
    tipOptionsText: (profile.restaurant.settings?.tipOptions || [5, 10, 15]).join(", "),
    allowReviewUpdates: Boolean(profile.restaurant.settings?.allowReviewUpdates),
  });
  const [busy, setBusy] = useState(false);

  async function saveRestaurant(event) {
    event.preventDefault(); setBusy(true);
    try {
      const { tipOptionsText, ...restaurantForm } = form;
      const payload = {
        ...restaurantForm,
        taxPercent: Number(form.taxPercent),
        serviceChargePercent: Number(form.serviceChargePercent),
        tipOptions: tipOptionsText.trim() ? tipOptionsText.split(",").map((value) => Number(value.trim())) : [],
      };
      const { data } = await api.patch("/admin/restaurant", payload);
      onProfileUpdate((current) => ({ ...current, restaurant: { ...current.restaurant, ...data, settings: { ...current.restaurant.settings, taxPercent: data.taxPercent, serviceChargePercent: data.serviceChargePercent, tipOptions: data.tipOptions, allowReviewUpdates: data.allowReviewUpdates } } }));
      notify("Restaurant settings saved.");
    } catch (error) { notify(getErrorMessage(error), "error"); }
    finally { setBusy(false); }
  }

  return (
    <div className="page-section">
      <SectionTitle eyebrow="MAKE IT YOURS" title="Restaurant settings" description="A few details that make the experience feel like your place." />
      <div className="settings-grid settings-grid-single">
        <section className="panel settings-panel"><div className="panel-heading"><div><span className="eyebrow">YOUR RESTAURANT</span><h2>Public details & charges</h2></div></div>
          <form className="modal-form" onSubmit={saveRestaurant}>
            <label>Restaurant name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></label>
            <div className="form-grid-two"><label>Contact phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} maxLength={40} /></label><label>Currency<select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>{["RWF", "USD", "EUR", "GBP", "KES", "UGX", "TZS"].map((currency) => <option key={currency}>{currency}</option>)}</select></label></div>
            <label>Address<input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={255} /></label>
            <div className="form-grid-two"><label>Tax <span className="optional">Percent</span><input type="number" min="0" max="100" step="0.01" value={form.taxPercent} onChange={(e) => setForm({ ...form, taxPercent: e.target.value })} /></label><label>Service charge <span className="optional">Percent</span><input type="number" min="0" max="100" step="0.01" value={form.serviceChargePercent} onChange={(e) => setForm({ ...form, serviceChargePercent: e.target.value })} /></label></div>
            <label>Suggested tip percentages <span className="optional">Comma-separated · guests can always choose no tip</span><input value={form.tipOptionsText} onChange={(e) => setForm({ ...form, tipOptionsText: e.target.value })} placeholder="5, 10, 15" /></label>
            <label className="checkbox-setting"><input type="checkbox" checked={form.allowReviewUpdates} onChange={(e) => setForm({ ...form, allowReviewUpdates: e.target.checked })} /><span><strong>Allow guests to update a submitted review</strong><small>Guests may revise their feedback for the same completed session.</small></span></label>
            <p className="settings-note">Taxes and service charges are calculated by the server, shown before ordering, and saved with every order. Tips are optional, calculated on the food subtotal, and included in the requested bill.</p>
            <button className="button button-dark" disabled={busy}>{busy ? "Saving…" : "Save restaurant settings"} <ArrowRight size={15} /></button>
          </form>
        </section>
      </div>
      <section className="panel notification-sound-settings">
        <div className="panel-heading"><div><span className="eyebrow">STAY IN THE LOOP</span><h2>Notification sounds</h2></div><Bell size={18} /></div>
        <label className="checkbox-setting">
          <input type="checkbox" checked={notificationSoundEnabled} onChange={(event) => onNotificationSoundChange(event.target.checked)} />
          <span><strong>Play a sound for new customer activity</strong><small>Distinct sounds identify new orders, service requests, and bill requests. This preference is saved for your account on this device.</small></span>
        </label>
        {notificationSoundBlocked && <p className="notification-sound-hint" role="status">Your browser needs a user interaction before it can play audio. Use a test button below to enable sound.</p>}
        <div className="notification-sound-tests">
          <button type="button" className="button button-outline button-small" onClick={() => onTestNotificationSound("order")}>Test order sound</button>
          <button type="button" className="button button-outline button-small" onClick={() => onTestNotificationSound("service_request")}>Test service sound</button>
          <button type="button" className="button button-outline button-small" onClick={() => onTestNotificationSound("bill")}>Test bill sound</button>
        </div>
      </section>
      {isAdmin && <RetentionSettings notify={notify} currency={profile.restaurant.currency} />}
    </div>
  );
}

const retentionPresets = [7, 14, 30, 60, 90, 180, 365];

function RetentionSettings({ notify, currency }) {
  const [policies, setPolicies] = useState([]);
  const [history, setHistory] = useState([]);
  const [billingArchive, setBillingArchive] = useState(null);
  const [billingArchiveCount, setBillingArchiveCount] = useState(0);
  const [showBillingArchive, setShowBillingArchive] = useState(false);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [lastRun, setLastRun] = useState(null);
  const [nextScheduledAt, setNextScheduledAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingCategory, setSavingCategory] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const { data } = await api.get("/admin/retention");
      setPolicies(data.policies);
      setHistory(data.history);
      setBillingArchiveCount(data.billingArchiveCount);
      setLastRun(data.lastRun);
      setNextScheduledAt(data.nextScheduledAt);
      setError("");
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function toggleBillingArchive() {
    if (showBillingArchive) {
      setShowBillingArchive(false);
      return;
    }
    if (!billingArchive) {
      setArchiveLoading(true);
      try {
        const { data } = await api.get("/admin/retention/billing-archive");
        setBillingArchive(data);
      } catch (requestError) {
        setError(getErrorMessage(requestError));
        return;
      } finally {
        setArchiveLoading(false);
      }
    }
    setShowBillingArchive(true);
  }

  function updatePolicy(category, patch) {
    setPolicies((current) => current.map((policy) => policy.category === category ? { ...policy, ...patch } : policy));
  }

  async function savePolicy(policy) {
    setSavingCategory(policy.category);
    setError("");
    try {
      await api.patch(`/admin/retention/${policy.category}`, {
        enabled: policy.enabled,
        retentionDays: policy.retentionDays,
      });
      notify(`${policy.label} retention settings saved.`);
      await load();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setSavingCategory("");
    }
  }

  return (
    <section className="retention-section">
      <SectionTitle eyebrow="RESTAURANT-CONTROLLED DATA LIFECYCLE" title="Data retention & automatic deletion" description="Choose separate retention periods for this restaurant. The background job checks daily; these settings never affect another restaurant." />
      {error && <div className="inline-error" role="alert">{error}</div>}
      {lastRun && <div className={`retention-job-status ${lastRun.status === "failed" ? "retention-job-failed" : ""}`}>
        <Activity size={16} />
        <span><strong>Last background check: {titleCase(lastRun.status)}</strong><small>{lastRun.finished_at ? formatDate(lastRun.finished_at) : "In progress"} · {lastRun.categories_processed} active policy checks</small></span>
        {nextScheduledAt && <small>Next scheduled check: {formatDate(nextScheduledAt)}</small>}
      </div>}
      {loading ? <LoadingState label="Loading retention policies" /> : <div className="retention-policy-grid">
        {policies.map((policy) => (
          <article className="panel retention-policy-card" key={policy.category}>
            <div className="panel-heading">
              <div><span className="eyebrow">RETENTION POLICY</span><h2>{policy.label}</h2></div>
              <label className="retention-toggle"><input type="checkbox" checked={policy.enabled} onChange={(event) => updatePolicy(policy.category, { enabled: event.target.checked })} /><span>{policy.enabled ? "Enabled" : "Disabled"}</span></label>
            </div>
            <label>Keep records for
              <select value={policy.retentionDays == null ? "" : retentionPresets.includes(policy.retentionDays) ? String(policy.retentionDays) : "custom"}
                onChange={(event) => updatePolicy(policy.category, { retentionDays: event.target.value === "custom" ? 366 : event.target.value ? Number(event.target.value) : null })}>
                <option value="">Choose a duration</option>
                {retentionPresets.map((days) => <option value={days} key={days}>{days === 365 ? "1 year (365 days)" : `${days} days`}</option>)}
                <option value="custom">Custom duration</option>
              </select>
            </label>
            {(policy.retentionDays !== null && !retentionPresets.includes(policy.retentionDays)) || (policy.retentionDays === null && policy.enabled) ? (
              <label>Custom duration <span className="optional">1–36,500 days</span><input type="number" min="1" max="36500" step="1" value={policy.retentionDays ?? ""} onChange={(event) => updatePolicy(policy.category, { retentionDays: event.target.value ? Number(event.target.value) : null })} placeholder="Enter days" /></label>
            ) : null}
            {policy.category === "billing" && <p className="retention-safety-note">Expired paid or finalized bills are archived with payment transaction and order-line evidence before active billing records are removed. The archive is retained and is not purged by this policy.</p>}
            {policy.category === "reports" && <p className="retention-safety-note">Reports are generated on demand and are not stored as report files. Their underlying orders, bills, reviews, and service requests follow their own retention policies.</p>}
            {policy.category === "billing" && <button type="button" className="text-button retention-archive-button" onClick={toggleBillingArchive} disabled={archiveLoading}>{archiveLoading ? "Loading archive…" : `${showBillingArchive ? "Hide" : "View"} archived billing evidence (${billingArchiveCount})`}</button>}
            <div className="retention-preview">
              <strong>Before you enable deletion</strong>
              {policy.retentionDays == null ? <p>Choose a duration to preview the effect of this policy.</p> : policy.category === "reports" ? <p>No stored report files exist to delete. The configured period is recorded for this category; source data is retained under its own policy.</p> : <>
                <p>{policy.retentionDays} days after creation, eligible records are removed in the next daily background check.</p>
                <div><span>Eligible now</span><strong>{policy.preview.eligibleRecords}</strong></div>
                <div><span>Expiring in the next 7 days</span><strong>{policy.preview.approachingExpiration}</strong></div>
                <div><span>Estimated next deletion</span><strong>{policy.preview.nextDeletionAt ? formatDate(policy.preview.nextDeletionAt) : "None scheduled"}</strong></div>
              </>}
              {policy.category === "billing" && <p className="retention-warning">Financial evidence is preserved in the archive for accounting and legal review. Confirm that your organization’s recordkeeping obligations are met before enabling this policy.</p>}
            </div>
            <button type="button" className="button button-dark" disabled={savingCategory === policy.category || (policy.enabled && policy.retentionDays == null)} onClick={() => savePolicy(policy)}>
              {savingCategory === policy.category ? "Saving…" : `Save ${policy.label.toLowerCase()} policy`} <ArrowRight size={15} />
            </button>
          </article>
        ))}
      </div>}
      {showBillingArchive && <section className="panel settings-panel retention-history-panel">
        <div className="panel-heading"><div><span className="eyebrow">PRESERVED FINANCIAL EVIDENCE</span><h2>Archived billing records</h2></div></div>
        {billingArchive?.length ? <div className="retention-history-list">{billingArchive.map((archive) => <details className="retention-archive-item" key={archive.id}>
          <summary><strong>{archive.bill_snapshot.status.toUpperCase()} bill · {formatMoney(archive.bill_snapshot.total, currency)}</strong><span>{formatDate(archive.archived_at)} · archived after {archive.retention_days} days</span></summary>
          <p>Original bill: {archive.source_bill_id} · Requested {formatDate(archive.bill_snapshot.requested_at)}</p>
          <strong>Payment and reconciliation evidence</strong>
          {archive.payments_snapshot.length ? archive.payments_snapshot.map((payment) => <p key={payment.id}>{payment.payment_method} · {payment.status} · {formatMoney(payment.amount, currency)}{payment.transaction_reference ? ` · Ref: ${payment.transaction_reference}` : ""}{payment.verified_at ? ` · Verified ${formatDate(payment.verified_at)}` : ""}</p>) : <p>No payment records were attached to this bill.</p>}
          <strong>Archived order items</strong>
          {archive.orders_snapshot.flatMap((order) => order.items.map((item) => <p key={item.id}>{item.quantity} × {item.item_name} · {formatMoney(Number(item.quantity) * Number(item.unit_price), currency)}</p>))}
        </details>)}</div> : <EmptyState title="No archived bills" description="Archived billing records and payment evidence will be listed here." />}
      </section>}
      <section className="panel settings-panel retention-history-panel">
        <div className="panel-heading"><div><span className="eyebrow">AUDIT TRAIL</span><h2>Automatic deletion history</h2></div><button className="icon-button" type="button" aria-label="Refresh deletion history" onClick={load}><RefreshCw size={16} /></button></div>
        {history.length ? <div className="retention-history-list">{history.map((entry) => <article className="retention-history-row" key={entry.id}>
          <div><strong>{titleCase(entry.category.replaceAll("_", " "))}</strong><small>{formatDate(entry.created_at)} · {entry.retention_days ? `${entry.retention_days} day policy` : "No duration"}</small></div>
          <span className={`availability availability-${entry.status === "success" ? "available" : entry.status === "failed" ? "unavailable" : "unavailable"}`}>{titleCase(entry.status)}</span>
          <span>{entry.records_deleted} deleted{entry.records_archived ? ` · ${entry.records_archived} archived` : ""}</span>
          {entry.details && <small>{entry.details}</small>}
        </article>)}</div> : <EmptyState icon={Clock3} title="No deletion activity yet" description="Completed, skipped, and failed automatic retention actions will appear here." />}
      </section>
    </section>
  );
}

function StaffManagementPage({ notify }) {
  const [staff, setStaff] = useState([]);
  const [staffForm, setStaffForm] = useState({ name: "", email: "", password: "" });
  const [staffError, setStaffError] = useState("");

  const loadStaff = useCallback(async () => {
    try {
      const { data } = await api.get("/admin/staff");
      setStaff(data);
      setStaffError("");
    } catch (error) {
      setStaffError(getErrorMessage(error));
    }
  }, []);
  useEffect(() => { loadStaff(); }, [loadStaff]);

  async function addStaff(event) {
    event.preventDefault();
    setStaffError("");
    try {
      await api.post("/admin/staff", staffForm);
      setStaffForm({ name: "", email: "", password: "" });
      notify("Staff account created.");
      loadStaff();
    } catch (error) {
      setStaffError(getErrorMessage(error));
    }
  }

  async function toggleStaff(user) {
    if (!window.confirm(`${user.active ? "Deactivate" : "Activate"} ${user.name}’s account?`)) return;
    try {
      await api.patch(`/admin/staff/${user.id}`, { active: !Boolean(user.active) });
      notify(`${user.name}’s access updated.`);
      loadStaff();
    } catch (error) {
      setStaffError(getErrorMessage(error));
    }
  }

  return (
    <div className="page-section">
      <SectionTitle eyebrow="ACCOUNT ADMINISTRATION" title="Staff management" description="Add team members and manage their access to restaurant operations." />
      <div className="settings-grid settings-grid-single">
        <section className="panel settings-panel staff-panel">
          <div className="panel-heading"><div><span className="eyebrow">THE PEOPLE BEHIND IT</span><h2>Your staff</h2></div><span className="staff-count">{staff.length} account{staff.length === 1 ? "" : "s"}</span></div>
          {staffError && <div className="inline-error" role="alert">{staffError}</div>}
          <div className="staff-list">{staff.map((user) => <div className="staff-row" key={user.id}><span className="user-avatar">{user.name.slice(0, 1).toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.email} · Staff</small></div><span className={`availability availability-${user.active ? "available" : "unavailable"}`}>{user.active ? "Active" : "Inactive"}</span><button className="text-button" onClick={() => toggleStaff(user)}>{user.active ? "Deactivate" : "Activate"}</button></div>)}</div>
          <form className="add-staff-form" onSubmit={addStaff}><span className="eyebrow">ADD A STAFF MEMBER</span><label>Name<input value={staffForm.name} onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })} required minLength={2} maxLength={120} autoComplete="name" /></label><label>Email<input type="email" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} required autoComplete="email" /></label><label>Temporary password<input type="password" minLength={10} value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} required autoComplete="new-password" /></label><button className="button button-outline button-small"><Users size={14} /> Create staff account</button></form>
        </section>
      </div>
    </div>
  );
}

function Modal({ title, description, children, onClose }) {
  useEffect(() => {
    function onKeyDown(event) { if (event.key === "Escape") onClose(); }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-heading">
        <div className="modal-header"><div><h2 id="modal-heading">{title}</h2>{description && <p>{description}</p>}</div><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={18} /></button></div>
        {children}
      </section>
    </div>
  );
}

function titleCase(value = "") {
  return value.split(/[_\s]+/).map((part) => part ? `${part[0].toUpperCase()}${part.slice(1)}` : "").join(" ");
}

function serviceLabel(value) {
  return ({ waiter: "A waiter for the table", water: "A glass of water, please", cutlery: "Extra cutlery", napkins: "Extra napkins", cleaning: "Table cleaning", assistance: "A little assistance", other: "Something else" })[value] || titleCase(value);
}

function serviceNumber(value) {
  const numbers = { waiter: "01", water: "02", cutlery: "03", napkins: "04", cleaning: "05", assistance: "06", other: "07" };
  return numbers[value] || "07";
}
