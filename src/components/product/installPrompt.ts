type Platform = "ios" | "android";
type InstallPrompt = Event & {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
};

const preference = "anti-selek:home-screen";
let platform: Platform | null = null;
let dismissed = false;
let prompt: InstallPrompt | null = null;

const listeners = new Set<() => void>();
export function subscribeToInstall(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function installPlatform(placement: "settings" | "banner") {
  return placement === "banner" && dismissed ? null : platform;
}

export function dismissInstallBanner() {
  dismissed = true;
  listeners.forEach(listener => listener());
}

export function confirmHomeScreenAdded() {
  try { localStorage.setItem(preference, "confirmed"); } catch { /* Storage is optional. */ }
  dismissInstallBanner();
}

function installed() {
  platform = null;
  prompt = null;
  try { localStorage.setItem(preference, "installed"); } catch { /* Storage is optional. */ }
  dismissInstallBanner();
}

async function checkAndroidInstall() {
  const browser = navigator as Navigator & {
    getInstalledRelatedApps?: () => Promise<{ platform: string }[]>;
  };
  if (!browser.getInstalledRelatedApps) return;
  try {
    // The manifest lists only Anti-Selek itself as a related web app.
    const apps = await browser.getInstalledRelatedApps();
    if (!platform) return; // A live installation event takes precedence.
    if (apps.some(app => app.platform === "webapp")) {
      installed();
    } else if (localStorage.getItem(preference) === "installed") {
      localStorage.removeItem(preference);
      dismissed = false;
      listeners.forEach(listener => listener());
    }
  } catch { /* Browser detection is optional. Keep the manual guide available. */ }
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
  try {
    const saved = localStorage.getItem(preference);
    dismissed = saved === "confirmed" || saved === "installed";
  } catch { /* Keep showing the suggestion when storage is unavailable. */ }
  window.addEventListener("storage", event => {
    if (event.key === preference && (event.newValue === "confirmed" || event.newValue === "installed")) {
      dismissInstallBanner();
    }
  });
  if (platform === "android") {
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      prompt = event as InstallPrompt;
    });
    void checkAndroidInstall();
  }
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
