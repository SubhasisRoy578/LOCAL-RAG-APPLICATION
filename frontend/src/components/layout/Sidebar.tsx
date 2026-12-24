import { NavLink } from 'react-router-dom';
import type { ComponentType, SVGProps } from 'react';
import {
  AnalyticsIcon,
  BenchmarkIcon,
  BookmarkIcon,
  CloseIcon,
  DashboardIcon,
  DatabaseIcon,
  DocumentIcon,
  InsightsIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  WorkspaceIcon,
} from '@/components/icons';
import { useApp } from '@/context/AppContext';
import { usePwa } from '@/lib/usePwa';

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

interface NavItem {
  to: string;
  label: string;
  icon: IconType;
  end?: boolean;
}

interface NavSection {
  label: string;
  items: NavItem[];
}

const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Dashboard', icon: DashboardIcon, end: true },
      { to: '/workspaces', label: 'Workspaces', icon: WorkspaceIcon },
      { to: '/documents', label: 'Documents', icon: DocumentIcon },
      { to: '/search', label: 'Search', icon: SearchIcon },
      { to: '/insights', label: 'Insights', icon: InsightsIcon },
      { to: '/findings', label: 'Saved findings', icon: BookmarkIcon },
    ],
  },
  {
    label: 'Evaluate',
    items: [
      { to: '/analytics', label: 'Analytics', icon: AnalyticsIcon },
      { to: '/benchmark', label: 'Benchmark', icon: BenchmarkIcon },
    ],
  },
  {
    label: 'System',
    items: [
      { to: '/backup', label: 'Backup & restore', icon: DatabaseIcon },
      { to: '/settings', label: 'Settings', icon: SettingsIcon },
    ],
  },
];

interface SidebarProps {
  onNavigate?: () => void;
  onClose?: () => void;
}

export function Sidebar({ onNavigate, onClose }: SidebarProps) {
  const { documents } = useApp();
  const pwa = usePwa();

  return (
    <div className="flex h-full flex-col bg-[linear-gradient(180deg,#0d1528_0%,#070c16_100%)] text-slate-300">
      <div className="flex h-16 items-center gap-3 border-b border-white/[0.07] px-5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 via-indigo-500 to-sky-400 text-white shadow-lg shadow-indigo-950/50 ring-1 ring-white/15">
          <DocumentIcon className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold tracking-[-0.01em] text-white">LocalRAG</p>
          <p className="truncate text-xs font-medium uppercase tracking-[0.1em] text-[#9aa8be]">
            Document intelligence
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="ml-auto flex h-9 w-9 items-center justify-center rounded-xl text-[#9aa8be] transition-colors hover:bg-white/10 hover:text-white lg:hidden"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5" aria-label="Main navigation">
        {NAV_SECTIONS.map((section) => (
          <div key={section.label}>
            <p className="mb-2 px-3 text-xs font-semibold uppercase tracking-[0.12em] text-[#9aa8be]">
              {section.label}
            </p>
            <div className="space-y-1">
              {section.items.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    `group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-[background-color,color,box-shadow] duration-150 ${
                      isActive
                        ? 'bg-white/[0.08] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                        : 'text-[#91a0b8] hover:bg-white/[0.05] hover:text-white'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-[#818cf8]"
                        />
                      )}
                      <Icon
                        className={`h-[18px] w-[18px] shrink-0 transition-colors $                          {isActive ? 'text-[#a5b4fc]' : 'text-[#9aa8be] group-hover:text-white'
                        }`}
                      />
                      <span className="flex-1">{label}</span>
                      {to === '/documents' && documents.length > 0 && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                            isActive
                              ? 'bg-[#818cf8]/20 text-[#c7d2fe]'
                              : 'bg-white/[0.06] text-[#8f9cb3]'
                          }`}
                        >
                          {documents.length}
                        </span>
                      )}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-3">
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.035] p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <ShieldIcon className="h-4 w-4 text-[#a5b4fc]" />
            Private by design
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[#8b99b0]">
            Your documents stay in this browser. No uploads to a server.
          </p>
          <div className="mt-3 flex items-center gap-2 border-t border-white/[0.07] pt-3 text-xs font-medium text-[#8b99b0]">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                pwa.online ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            {pwa.online ? 'Online' : 'Offline'}
            <span aria-hidden="true" className="text-[#56637a]">
              ·
            </span>
            {pwa.offlineReady ? 'Offline ready' : 'Online app'}
          </div>
        </div>
      </div>
    </div>
  );
}
