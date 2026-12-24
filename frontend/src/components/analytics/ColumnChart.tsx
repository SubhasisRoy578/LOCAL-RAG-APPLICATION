export interface ColumnChartItem {
  key?: string;
  label: string;
  value: number;
  title?: string;
}

interface ColumnChartProps {
  items: ColumnChartItem[];
  ariaLabel: string;
}

/** Vertical columns for a short series, for example searches per day. */
export function ColumnChart({ items, ariaLabel }: ColumnChartProps) {
  const max = Math.max(...items.map((item) => item.value), 0);
  return (
    <div role="group" aria-label={ariaLabel} className="w-full">
      <div className="flex items-end gap-1 sm:gap-1.5">
        {items.map((item, index) => {
          const height = max > 0 ? Math.max(0, Math.min(100, (item.value / max) * 100)) : 0;
          const barHeight = item.value > 0 ? Math.max(4, height) : 0;
          return (
            <div
              key={item.key ?? `${item.label}-${index}`}
              className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1"
              title={item.title ?? `${item.label}: ${item.value}`}
            >
              <span className="text-xs font-semibold tabular-nums text-slate-500">
                {item.value > 0 ? item.value : ''}
              </span>
              <div className="flex h-28 w-full items-end justify-center rounded-t-md bg-slate-100/70">
                <div
                  role="img"
                  aria-label={`${item.label}: ${item.value}`}
                  className="w-full max-w-6 rounded-t-md bg-gradient-to-t from-indigo-600 to-sky-400"
                  style={{ height: `${barHeight}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-1 sm:gap-1.5">
        {items.map((item, index) => (
          <span
            key={item.key ?? `${item.label}-${index}`}
            aria-hidden="true"
            className="min-w-0 flex-1 truncate text-center text-xs tabular-nums text-slate-500"
          >
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}
