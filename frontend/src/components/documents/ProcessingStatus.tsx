import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';

interface ProcessingStatusProps {
  title: ReactNode;
  stage: string;
  percent: number;
  cancelling?: boolean;
  onCancel: () => void;
}

export function ProcessingStatus({
  title,
  stage,
  percent,
  cancelling = false,
  onCancel,
}: ProcessingStatusProps) {
  const safePercent = Math.max(0, Math.min(100, percent));

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50/90 to-sky-50/70 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100">
            <span className="spin h-3.5 w-3.5 rounded-full border-2 border-indigo-500 border-t-transparent" />
          </span>
          <div className="min-w-0">
            <p className="min-w-0 text-sm font-semibold leading-5 text-slate-900">{title}</p>
            <p className="mt-0.5 text-xs leading-5 text-slate-600">{stage}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="text-xs font-semibold text-indigo-700 tabular-nums">
            {safePercent}%
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={onCancel}
            disabled={cancelling}
            aria-label="Cancel processing"
          >
            {cancelling ? 'Cancelling…' : 'Cancel'}
          </Button>
        </div>
      </div>
      <div
        role="progressbar"
        aria-label="Processing progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={safePercent}
        className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-indigo-100"
      >
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-indigo-400 transition-[width] duration-200"
          style={{ width: `${safePercent}%` }}
        />
      </div>
    </div>
  );
}
