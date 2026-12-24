import type { ReactNode } from 'react';

type Tone = 'slate' | 'indigo' | 'green' | 'amber' | 'red' | 'sky' | 'violet';

const TONE_CLASSES: Record<Tone, string> = {
  slate: 'border-slate-200 bg-slate-100 text-slate-700',
  indigo: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  amber: 'border-amber-200 bg-amber-50 text-amber-800',
  red: 'border-red-200 bg-red-50 text-red-700',
  sky: 'border-sky-200 bg-sky-50 text-sky-700',
  violet: 'border-violet-200 bg-violet-50 text-violet-700',
};

export function Badge({ tone = 'slate', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-5 tracking-[0.01em] ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}
