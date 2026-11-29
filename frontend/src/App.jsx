import { useCallback, useEffect, useState } from "react";
import { Route, Routes } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import AdminPage from "./pages/AdminPage.jsx";
import CustomerPage from "./pages/CustomerPage.jsx";
import ReservationPage from "./pages/ReservationPage.jsx";
import { applyPendingUpdate } from "./lib/sw-update.js";

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("dd-theme") || "light");
  const [toast, setToast] = useState(null);
  const [pendingUpdate, setPendingUpdate] = useState(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("dd-theme", theme);
  }, [theme]);

  useEffect(() => {
    const timer = toast ? window.setTimeout(() => setToast(null), 4200) : undefined;
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    function onOnline() {
      setToast({ message: "You’re back online. Live updates and new orders have resumed.", type: "success", id: Date.now() });
    }
    function onUpdate(event) {
      setPendingUpdate(event.detail || "pending");
    }
    window.addEventListener("online", onOnline);
    window.addEventListener("e-meza:update-ready", onUpdate);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("e-meza:update-ready", onUpdate);
    };
  }, []);

  function toggleTheme() {
    setTheme((current) => current === "light" ? "dark" : "light");
  }

  const showToast = useCallback((message, type = "success") => {
    setToast({ message, type, id: Date.now() });
  }, []);

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <Routes>
        <Route path="/admin/*" element={<AdminPage theme={theme} toggleTheme={toggleTheme} notify={showToast} />} />
        <Route path="/reserve" element={<ReservationPage theme={theme} toggleTheme={toggleTheme} notify={showToast} />} />
        <Route path="*" element={<CustomerPage theme={theme} toggleTheme={toggleTheme} notify={showToast} />} />
      </Routes>
      {pendingUpdate && (
        <div className="update-banner" role="status">
          <RefreshCw size={15} />
          <span>A new version of E-Meza is ready.</span>
          <button
            type="button"
            onClick={() => {
              applyPendingUpdate(pendingUpdate === "pending" ? null : pendingUpdate);
              window.setTimeout(() => window.location.reload(), 260);
            }}
          >
            Refresh now
          </button>
        </div>
      )}
      {toast && (
        <div className={`toast toast-${toast.type}`} role="status" key={toast.id}>
          <span className="toast-dot" />
          {toast.message}
          <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => setToast(null)}>×</button>
        </div>
      )}
    </>
  );
}
