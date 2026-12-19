type Platform = "ios" | "android";
type InstallPrompt = Event & {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
};

const preference = "anti-selek:home-screen";
let platform: Platform | null = null;
let returning = false;
let dismissed = false;
let prompt: InstallPrompt | null = null;

const listeners = new Set<() => void>();
export function subscribeToInstall(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function installPlatform(placement: "settings" | "banner") {
  return placement === "banner" && (!returning || dismissed) ? null : platform;
}

export function dismissInstallBanner() {
  dismissed = true;
  try { localStorage.setItem(preference, "dismissed"); } catch { /* Storage is optional. */ }
  listeners.forEach(listener => listener());
}

function installed() {
  platform = null;
  prompt = null;
  dismissInstallBanner();
}

export function prepareHomeScreenInstall() {
  const { userAgent, maxTouchPoints } = navigator;
  if (/iPhone|iPod|iPad/i.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) {
    platform = "ios";
  } else if (/Android/i.test(userAgent)) {
    platform = "android";
  } else return;

  const standalone = window.matchMedia("(display-mode: standalone)");
  if (standalone.matches || ("standalone" in navigator && navigator.standalone)) {
    installed();
    return;
  }
  standalone.addEventListener("change", event => { if (event.matches) installed(); });
  window.addEventListener("appinstalled", installed);
  if (platform === "android") {
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      prompt = event as InstallPrompt;
    });
  }

  // A reload or a club switch in the first tab is still the first visit.
  try {
    const saved = localStorage.getItem(preference);
    dismissed = saved === "dismissed";
    if (!saved) {
      sessionStorage.setItem(preference, "first");
      localStorage.setItem(preference, "visited");
    }
    returning = sessionStorage.getItem(preference) !== "first";
  } catch { /* Keep the settings action available without prompting. */ }
  window.addEventListener("storage", event => {
    if (event.key === preference && event.newValue === "dismissed") {
      dismissed = true;
      listeners.forEach(listener => listener());
    }
  });
}

export async function requestNativeInstall() {
  if (!prompt) return false;
  const current = prompt;
  prompt = null; // A browser prompt can only be used once, even after cancellation.
  try {
    const choice = await current.prompt();
    if (choice?.outcome === "accepted") installed();
    return true;
  } catch {
    return false;
  }
}
