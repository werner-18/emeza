function runningOnDevServer() {
  return Boolean(document.querySelector('script[src="/@vite/client"]'));
}

export function watchServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // Never cache the Vite dev server; only real deployments register a worker.
  if (runningOnDevServer()) return;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    window.dispatchEvent(new Event("e-meza:updated"));
  });

  async function register() {
    try {
      const registration = await navigator.serviceWorker.register("/service-worker.js");
      const announce = (worker) => window.dispatchEvent(new CustomEvent("e-meza:update-ready", { detail: worker }));
      if (registration.waiting) announce(registration.waiting);
      registration.addEventListener("updatefound", () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => {
          if (installing.state === "installed" && navigator.serviceWorker.controller) announce(installing);
        });
      });
    } catch (error) {
      console.error("Service worker registration failed:", error);
    }
  }

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

export function applyPendingUpdate(worker) {
  if (worker && typeof worker.postMessage === "function") worker.postMessage({ type: "SKIP_WAITING" });
}
