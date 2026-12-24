import type { ReactNode } from 'react';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  InfoIcon,
} from '@/components/icons';

type NoticeTone = 'success' | 'warning' | 'error' | 'info';

interface NoticeProps {
  tone?: NoticeTone;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
  role?: 'status' | 'alert';
}

const TONE_CLASSES: Record<NoticeTone, string> = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  error: 'border-red-200 bg-red-50 text-red-800',
  info: 'border-indigo-200 bg-indigo-50 text-indigo-800',
};

const ICON_CLASSES: Record<NoticeTone, string> = {
  success: 'text-emerald-500',
  warning: 'text-amber-500',
  error: 'text-red-500',
  info: 'text-indigo-500',
};

export function Notice({ tone = 'info', children, action, className = '', role }: NoticeProps) {
  const Icon =
    tone === 'success' ? CheckCircleIcon : tone === 'info' ? InfoIcon : AlertTriangleIcon;
  const resolvedRole = role ?? (tone === 'error' || tone === 'warning' ? 'alert' : 'status');

  return (
    <div
      role={resolvedRole}
      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm shadow-sm ${TONE_CLASSES[tone]} ${className}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${ICON_CLASSES[tone]}`} />
        <div className="min-w-0 leading-6">{children}</div>
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}
