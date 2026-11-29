import { Link } from "react-router-dom";
import { Moon, Sun } from "lucide-react";
import { Brand } from "./Brand.jsx";

export function SiteNavbar({ theme, toggleTheme, links = [], active = "", action }) {
  return (
    <header className="site-nav">
      <div className="site-nav-inner">
        <Brand />
        {links.length > 0 && (
          <nav className="site-nav-links" aria-label="Main navigation">
            {links.map((link) => (link.to
              ? <Link key={link.label} to={link.to} className={active === link.id ? "active" : ""} aria-current={active === link.id ? "page" : undefined}>{link.label}</Link>
              : <button key={link.label} type="button" className={active === link.id ? "active" : ""} onClick={link.onClick}>{link.label}</button>
            ))}
          </nav>
        )}
        <div className="site-nav-actions">
          <button type="button" className="icon-button" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}>
            {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
          </button>
          {action}
        </div>
      </div>
    </header>
  );
}

export function SiteFooter({ tagline = "A little more thoughtful, every time.", columns = [], note }) {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <Brand />
          <p>{tagline}</p>
        </div>
        {columns.length > 0 && (
          <div className="site-footer-columns">
            {columns.map((column) => (
              <div className="site-footer-column" key={column.title}>
                <strong>{column.title}</strong>
                {column.links.map((link) => (link.to
                  ? <Link key={link.label} to={link.to}>{link.label}</Link>
                  : <button key={link.label} type="button" onClick={link.onClick}>{link.label}</button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="site-footer-bottom">
        <div className="site-footer-bottom-inner">
          <span>{note || "© 2026 E-Meza"}</span>
          <span>Secure table session · Your order goes straight to your server</span>
        </div>
      </div>
    </footer>
  );
}
