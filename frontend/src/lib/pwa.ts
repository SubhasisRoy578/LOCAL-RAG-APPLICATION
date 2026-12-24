/**
 * Progressive Web App support: service worker registration, install prompt,
 * update notification and online/offline state.
 * The service worker only caches app files. IndexedDB, localStorage and model
 * files are never removed by an app update.
 */

export interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface PwaState {
  online: boolean;
  /** True when the service worker controls this page and app files are cached. */
  offlineReady: boolean;
  /** True when a new service worker is installed and waits for approval. */
  updateReady: boolean;
  /** True when the browser offers its install prompt. */
  installAvailable: boolean;
  /** True when the app runs as an installed app window. */
  standalone: boolean;
  /** Null when unknown, true when the browser granted persistent storage. */
  persisted: boolean | null;
  updateChecking: boolean;
  /** True when this browser can save app files with a service worker and Cache Storage. */
  offlineSupported: boolean;
  /** True when this browser offers persistent storage protection. */
  persistentStorageSupported: boolean;
}

const listeners = new Set<() => void>();
let initialized = false;

function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      (navigator as { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

function supportsOfflineApp(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    typeof navigator.serviceWorker !== 'undefined' &&
    typeof caches !== 'undefined'
  );
}

function supportsPersistentStorage(): boolean {
  if (typeof navigator === 'undefined') return false;
  const storage = (navigator as { storage?: { persist?: unknown } }).storage;
  return typeof storage?.persist === 'function';
}

let state: PwaState = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  offlineReady: false,
  updateReady: false,
  installAvailable: false,
  standalone: isStandalone(),
  persisted: null,
  updateChecking: false,
  offlineSupported: supportsOfflineApp(),
  persistentStorageSupported: supportsPersistentStorage(),
};

let installEvent: InstallPromptEvent | null = null;
let registration: ServiceWorkerRegistration | null = null;
let reloadingForUpdate = false;
let swSupported = false;

function setState(patch: Partial<PwaState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribePwa(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPwaState(): PwaState {
  return state;
}

async function refreshPersisted(): Promise<void> {
  if (!supportsPersistentStorage()) {
    setState({ persisted: null, persistentStorageSupported: false });
    return;
  }
  try {
    const storage = (navigator as { storage?: { persisted?: () => Promise<boolean>; persist?: () => Promise<boolean> } }).storage;
    if (!storage?.persisted) return;
    let persisted = await storage.persisted();
    if (!persisted && storage.persist) {
      try {
        persisted = await storage.persist();
      } catch {
        persisted = false;
      }
    }
    setState({ persisted });
  } catch {
    setState({ persisted: null });
  }
}

function setOfflineReady(): void {
  const controlled = Boolean(navigator.serviceWorker?.controller);
  if (controlled !== state.offlineReady) setState({ offlineReady: controlled });
}

function handleControllerChange(): void {
  setOfflineReady();
  if (reloadingForUpdate) {
    window.location.reload();
  }
}

async function registerServiceWorker(): Promise<void> {
  if (!swSupported || registration) return;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
    registration = reg;

    if (reg.waiting && navigator.serviceWorker.controller) {
      setState({ updateReady: true });
    }

    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        // An installed worker that waits is a new version of the app.
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          setState({ updateReady: true });
        }
      });
    });

    navigator.serviceWorker.ready
      .then(() => {
        setOfflineReady();
      })
      .catch(() => {
        // The page still works without a service worker.
      });
    setOfflineReady();
  } catch {
    // Registration can fail on an insecure origin or in private mode.
  }
}

export function initPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('online', () => setState({ online: true }));
  window.addEventListener('offline', () => setState({ online: false }));

  window.addEventListener('beforeinstallprompt', (event) => {
    // Keep the event so the app can show its own install button.
    event.preventDefault();
    installEvent = event as InstallPromptEvent;
    setState({ installAvailable: true });
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    setState({ installAvailable: false, standalone: isStandalone() });
  });

  try {
    const query = window.matchMedia?.('(display-mode: standalone)');
    query?.addEventListener?.('change', () => setState({ standalone: isStandalone() }));
  } catch {
    // Display mode detection is optional.
  }

  swSupported = supportsOfflineApp() && import.meta.env.PROD;
  if (swSupported) {
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
    if (document.readyState === 'complete') {
      void registerServiceWorker();
    } else {
      window.addEventListener('load', () => void registerServiceWorker(), { once: true });
    }
  }

  setState({
    online: navigator.onLine !== false,
    offlineSupported: supportsOfflineApp(),
    persistentStorageSupported: supportsPersistentStorage(),
  });
  void refreshPersisted();
}

/** Show the browser install prompt. Returns the user's choice, or null when it is unavailable. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | null> {
  const event = installEvent;
  if (!event) return null;
  try {
    await event.prompt();
    const choice = await event.userChoice;
    installEvent = null;
    setState({ installAvailable: false });
    return choice.outcome;
  } catch {
    return null;
  }
}

export type UpdateCheckResult = 'update' | 'current' | 'offline' | 'unavailable';

/** Ask the browser to fetch the service worker file again. */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!state.online) return 'offline';
  if (!registration) return 'unavailable';
  setState({ updateChecking: true });
  try {
    await registration.update();
    const waiting = Boolean(registration.waiting) && Boolean(navigator.serviceWorker.controller);
    if (waiting) setState({ updateReady: true, updateChecking: false });
    else setState({ updateChecking: false });
    return waiting ? 'update' : 'current';
  } catch {
    setState({ updateChecking: false });
    return 'unavailable';
  }
}

/** Activate the waiting service worker and reload the page. */
export function applyUpdate(): void {
  const waiting = registration?.waiting;
  reloadingForUpdate = true;
  if (waiting) {
    waiting.postMessage({ type: 'SKIP_WAITING' });
    // Fall back to a reload if the worker does not take control quickly.
    window.setTimeout(() => window.location.reload(), 4000);
  } else {
    window.location.reload();
  }
}

/** Hide the update banner until the next page load. */
export function dismissUpdate(): void {
  setState({ updateReady: false });
}
