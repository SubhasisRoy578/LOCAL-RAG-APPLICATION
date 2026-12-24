import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import {
  ChevronRightIcon,
  DownloadIcon,
  MenuIcon,
  MoonIcon,
  RefreshIcon,
  SunIcon,
  WifiIcon,
  WifiOffIcon,
} from '@/components/icons';
import { Sidebar } from '@/components/layout/Sidebar';
import { useApp } from '@/context/AppContext';
import { applyUpdate, dismissUpdate, promptInstall } from '@/lib/pwa';
import { useTheme } from '@/lib/theme';
import { usePwa as usePwaState } from '@/lib/usePwa';

const DRAWER_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PAGE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/workspaces': 'Workspaces',
  '/documents': 'Documents',
  '/search': 'Search',
  '/insights': 'Insights',
  '/findings': 'Saved findings',
  '/analytics': 'Analytics',
  '/benchmark': 'Benchmark',
  '/backup': 'Backup & restore',
  '/settings': 'Settings',
};

export function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const location = useLocation();
  const pageTitle = PAGE_TITLES[location.pathname] ?? 'LocalRAG';
  const pwa = usePwaState();
  const { storageWriteError } = useApp();
  const theme = useTheme();

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const panel = drawerRef.current;
      if (!panel) return;
      const closeButton = panel.querySelector<HTMLElement>(DRAWER_FOCUSABLE);
      closeButton?.focus();
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = drawerRef.current;
      if (!panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE)).filter(
        (item) => item.offsetParent !== null,
      );
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      const opener = menuButtonRef.current;
      if (opener && opener.isConnected) opener.focus();
    };
  }, [mobileOpen]);

  return (
    <div className="min-h-screen">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-xl focus:bg-[var(--surface)] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-indigo-700 focus:shadow-lg"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[272px] lg:block">
        <Sidebar />
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            className="overlay-enter absolute inset-0 bg-slate-950/55 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside
            ref={drawerRef}
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="drawer-enter absolute inset-y-0 left-0 w-[280px] max-w-[86vw] shadow-2xl"
          >
            <Sidebar
              onNavigate={() => setMobileOpen(false)}
              onClose={() => setMobileOpen(false)}
            />
          </aside>
        </div>
      )}

      <div
        className="flex min-h-screen flex-col lg:pl-[272px]"
        inert={mobileOpen ? true : undefined}
      >
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200/70 bg-[var(--header-bg)] px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <button
            ref={menuButtonRef}
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            aria-controls="mobile-navigation"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 lg:hidden"
          >
            <MenuIcon className="h-5 w-5" />
          </button>

          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="hidden text-slate-500 sm:inline">LocalRAG</span>
            <ChevronRightIcon className="hidden h-3.5 w-3.5 text-slate-300 sm:inline" />
            <span className="truncate font-semibold tracking-[-0.01em] text-slate-900">
              {pageTitle}
            </span>
          </div>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={theme.toggle}
              aria-label={
                theme.resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
              }
              title={
                theme.resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
              }
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-[var(--surface)] text-slate-600 shadow-sm transition-colors hover:border-slate-300 hover:text-indigo-700"
            >
              {theme.resolved === 'dark' ? (
                <SunIcon className="h-4 w-4" />
              ) : (
                <MoonIcon className="h-4 w-4" />
              )}
            </button>

            {pwa.installAvailable && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void promptInstall()}
                aria-label="Install LocalRAG app"
              >
                <DownloadIcon className="h-4 w-4" />
                <span className="hidden sm:inline">Install app</span>
              </Button>
            )}

            <span
              role="status"
              aria-label={
                pwa.online ? 'Connection status: online' : 'Connection status: offline'
              }
              title={
                pwa.online
                  ? 'You are online.'
                  : 'You are offline. Saved documents and app files stay on this device.'
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
                pwa.online
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              {pwa.online ? (
                <WifiIcon className="h-3.5 w-3.5" />
              ) : (
                <WifiOffIcon className="h-3.5 w-3.5" />
              )}
              <span>{pwa.online ? 'Online' : 'Offline'}</span>
            </span>
          </div>
        </header>

        {(storageWriteError || pwa.updateReady || !pwa.online) && (
          <div className="mx-auto w-full max-w-7xl space-y-3 px-4 pt-5 sm:px-6 lg:px-8">
            {storageWriteError && (
              <Notice tone="error" role="alert">
                The latest changes could not be saved in this browser. Storage may be full or
                blocked. Free space or delete documents before closing this tab.
              </Notice>
            )}

            {pwa.updateReady && (
              <Notice
                tone="info"
                role="alert"
                action={
                  <>
                    <Button variant="secondary" size="sm" onClick={applyUpdate}>
                      <RefreshIcon className="h-3.5 w-3.5" />
                      Reload to update
                    </Button>
                    <Button variant="ghost" size="sm" onClick={dismissUpdate}>
                      Later
                    </Button>
                  </>
                }
              >
                A new version of LocalRAG is ready. Your documents and settings stay saved
                in this browser.
              </Notice>
            )}

            {!pwa.online && (
              <Notice tone="warning" role="status">
                {pwa.offlineSupported
                  ? 'You are offline. Saved documents, browsing and keyword search still work from this browser. Model downloads and meaning search need the internet until the model is saved on this device.'
                  : 'You are offline. This browser does not support offline app files, so it cannot open LocalRAG without the internet. Saved documents in this open tab still work.'}
              </Notice>
            )}
          </div>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8 lg:py-8"
        >
          <Suspense
            fallback={
              <div role="status" className="ui-card p-6 text-sm text-slate-500">
                Loading page…
              </div>
            }
          >
            <div key={location.pathname} className="page-enter">
              <Outlet />
            </div>
          </Suspense>
        </main>
      </div>
    </div>
  );
}
