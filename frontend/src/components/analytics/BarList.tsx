export interface BarListItem {
  key?: string;
  label: string;
  value: number;
  display: string;
}

interface BarListProps {
  items: BarListItem[];
  ariaLabel: string;
  /** Fixed maximum for the bar width, for example 1 for a 0–1 rate. */
  maxValue?: number;
}

/** Horizontal bars with a label and a measured value for every row. */
export function BarList({ items, ariaLabel, maxValue }: BarListProps) {
  const max = maxValue ?? Math.max(...items.map((item) => item.value), 0);
  return (
    <ul aria-label={ariaLabel} className="space-y-3">
      {items.map((item, index) => {
        const width = max > 0 ? Math.max(0, Math.min(100, (item.value / max) * 100)) : 0;
        return (
          <li key={item.key ?? `${item.label}-${index}`}>
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 break-words font-medium text-slate-700">
                {item.label}
              </span>
              <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-600">
                {item.display}
              </span>
            </div>
            <div
              className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100"
              title={`${item.label}: ${item.display}`}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-sky-400"
                style={{ width: `${width}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
