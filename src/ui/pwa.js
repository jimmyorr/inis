/**
 * PWA Runtime Hardening (`src/ui/pwa.js`):
 * - Service Worker registration + update-ready notification (never interrupts active game mid-turn)
 * - Install prompt capture (`beforeinstallprompt`) + iOS Safari standalone detection
 * - Screen Wake Lock while an active game is visible (re-acquired on foreground)
 */

let deferredInstallPrompt = null;
let waitingWorker = null;
let wakeLockSentinel = null;
let wakeLockDesired = false;
let wakeLockPending = false;
let initialized = false;

export function isStandalone() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.navigator.standalone === true
  );
}

export function isIosSafari() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIos && !isOtherBrowser;
}

export function canPromptInstall() {
  return Boolean(deferredInstallPrompt) && !isStandalone();
}

export function shouldShowIosInstallHint() {
  return isIosSafari() && !isStandalone();
}

export async function triggerInstallPrompt() {
  if (!deferredInstallPrompt) return 'unavailable';
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  try {
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    return outcome || 'dismissed';
  } catch {
    return 'dismissed';
  }
}

export function applyPendingUpdate() {
  if (waitingWorker) {
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  } else {
    window.location.reload();
  }
}

async function requestWakeLockInternal() {
  if (!wakeLockDesired || wakeLockSentinel || wakeLockPending || document.visibilityState !== 'visible') return;
  if (!('wakeLock' in navigator) || !navigator.wakeLock?.request) return;
  wakeLockPending = true;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    if (!wakeLockDesired) {
      // The game ended while the request was in flight
      sentinel.release?.().catch(() => {});
      return;
    }
    wakeLockSentinel = sentinel;
    sentinel.addEventListener('release', () => {
      if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
    });
  } catch {
    // Low battery / unsupported / blocked — fail silently
  } finally {
    wakeLockPending = false;
  }
}

export function setWakeLockActive(active) {
  wakeLockDesired = Boolean(active);
  if (wakeLockDesired) {
    requestWakeLockInternal();
  } else if (wakeLockSentinel) {
    const s = wakeLockSentinel;
    wakeLockSentinel = null;
    s.release?.().catch(() => {});
  }
}

export function initPwa({
  onInstallChange = () => {},
  onUpdateReady = () => {},
  onInstalled = () => {},
} = {}) {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // Capture Android/Chromium install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    onInstallChange(true);
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    onInstallChange(false);
    onInstalled();
  });

  // Re-acquire Wake Lock and check for SW updates when app returns to foreground
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLockInternal();
      navigator.serviceWorker?.getRegistration?.('./')?.then((reg) => reg?.update?.()).catch(() => {});
    }
  });

  // Register Service Worker on secure origins (HTTPS or localhost/127.0.0.1)
  if (!('serviceWorker' in navigator)) return;
  const secure =
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';
  if (!secure) return;

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing || !waitingWorker) return;
    refreshing = true;
    window.location.reload();
  });

  const registerSw = async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });

      if (reg.waiting && navigator.serviceWorker.controller) {
        waitingWorker = reg.waiting;
        onUpdateReady();
      }

      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorker = installing;
            onUpdateReady();
          }
        });
      });
    } catch {
      // Service worker registration failed (e.g. private mode restrictions) — app still works normally
    }
  };

  if (document.readyState === 'complete') {
    registerSw();
  } else {
    window.addEventListener('load', registerSw, { once: true });
  }
}
