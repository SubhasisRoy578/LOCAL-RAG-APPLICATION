import type { ReactNode } from 'react';
import { Card } from '@/components/ui/Card';

interface StatCardProps {
  label: string;
  value: string;
  hint: string;
  icon: ReactNode;
  tone?: 'indigo' | 'sky' | 'emerald' | 'violet';
}

const TONE_CLASSES: Record<NonNullable<StatCardProps['tone']>, string> = {
  indigo: 'border-indigo-100 bg-indigo-50 text-indigo-600',
  sky: 'border-sky-200 bg-sky-50 text-sky-700',
  emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  violet: 'border-violet-200 bg-violet-50 text-violet-700',
};

export function StatCard({ label, value, hint, icon, tone = 'indigo' }: StatCardProps) {
  return (
    <Card className="ui-card-interactive p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-slate-500">{label}</p>
          <p className="mt-2 truncate text-3xl font-semibold tracking-[-0.03em] text-slate-900 tabular-nums">
            {value}
          </p>
        </div>
        <div
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${TONE_CLASSES[tone]}`}
        >
          {icon}
        </div>
      </div>
      <p className="mt-4 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">
        {hint}
      </p>
    </Card>
  );
}
