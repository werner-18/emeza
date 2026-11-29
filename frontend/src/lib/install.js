import { useEffect, useState } from "react";

export function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches
    || window.matchMedia("(display-mode: minimal-ui)").matches
    || navigator.standalone === true;
}

export function installInstructions() {
  const userAgent = navigator.userAgent;
  const appleMobile = /iPhone|iPad|iPod/i.test(userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(userAgent);
  const mac = /Macintosh|Mac OS X/i.test(userAgent) && !appleMobile;
  const platform = appleMobile ? "iPhone or iPad" : android ? "Android" : mac ? "Mac" : "desktop";
  const steps = appleMobile
    ? ["Open this page in Safari.", "Tap the Share button in the toolbar.", "Choose “Add to Home Screen”, then tap “Add”."]
    : android
      ? ["Tap the browser menu (⋮) in the top-right corner.", "Choose “Install app” or “Add to Home screen”.", "Confirm — E-Meza appears with your other apps."]
      : mac
        ? ["Safari: choose File → Add to Dock.", "Chrome or Edge: open the menu and choose Install E-Meza.", "Confirm to add it to your Dock and Applications."]
        : ["Select the install icon in the address bar, or open the browser menu.", "Choose “Install E-Meza”.", "It opens in its own window and appears with your other apps."];
  return { platform, steps };
}

export function useInstallPrompt() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(() => isStandalone());

  useEffect(() => {
    function onPrompt(event) {
      event.preventDefault();
      setPrompt(event);
    }
    function onInstalled() {
      setPrompt(null);
      setInstalled(true);
    }
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    if (navigator.getInstalledRelatedApps) {
      navigator.getInstalledRelatedApps()
        .then((apps) => { if (apps && apps.length) setInstalled(true); })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function install() {
    if (!prompt) return { outcome: "unavailable" };
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    setPrompt(null);
    if (outcome === "accepted") setInstalled(true);
    return { outcome };
  }

  return { canPrompt: Boolean(prompt), installed, install };
}
