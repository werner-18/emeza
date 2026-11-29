import { useState } from "react";
import { ArrowDown, ArrowRight, Bell, Check, Sparkles, WifiOff, X } from "lucide-react";
import { installInstructions, useInstallPrompt } from "../lib/install.js";

export function AdminInstall() {
  const { canPrompt, installed, install } = useInstallPrompt();
  const [guideOpen, setGuideOpen] = useState(false);
  const { platform, steps } = installInstructions();

  async function startInstall() {
    if (!canPrompt) {
      setGuideOpen(true);
      return;
    }
    const { outcome } = await install();
    if (outcome !== "accepted") setGuideOpen(true);
  }

  return (
    <>
      {installed ? (
        <div className="sidebar-install sidebar-install-done">
          <Check size={15} />
          <span><strong>App installed</strong><small>Open E-Meza from your home screen</small></span>
        </div>
      ) : (
        <button type="button" className="sidebar-install" onClick={startInstall}>
          <ArrowDown size={15} />
          <span><strong>Install app</strong><small>Use E-Meza like a native app</small></span>
        </button>
      )}

      {guideOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setGuideOpen(false); }}>
          <section className="modal-card install-help-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-install-title">
            <div className="modal-header">
              <div>
                <span className="eyebrow">TAKE E-MEZA WITH YOU</span>
                <h2 id="admin-install-title">Install on {platform}</h2>
                <p>Your workspace opens full screen, keeps live orders on screen and works on phones, tablets and computers.</p>
              </div>
              <button type="button" className="icon-button" aria-label="Close install instructions" onClick={() => setGuideOpen(false)}><X size={18} /></button>
            </div>
            <div className="install-benefits">
              <span><Sparkles size={15} /> Full screen, no browser bars</span>
              <span><WifiOff size={15} /> Saved pages stay available offline</span>
              <span><Bell size={15} /> Live order alerts on the device</span>
            </div>
            <ol className="install-steps">{steps.map((step) => <li key={step}>{step}</li>)}</ol>
            <div className="modal-actions">
              {canPrompt
                ? <button type="button" className="button button-dark" onClick={() => { setGuideOpen(false); startInstall(); }}>Install now <ArrowRight size={15} /></button>
                : <button type="button" className="button button-dark" onClick={() => setGuideOpen(false)}>Got it</button>}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
