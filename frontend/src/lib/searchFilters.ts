import type {
  DocumentFile,
  SearchDateFilterOption,
  SearchFileTypeFilter,
  SearchFilterValues,
  SearchSortOption,
} from '@/types';
import type { SearchMatch } from '@/lib/search';

/** Number of results added with each Load more click. */
export const PAGE_SIZE = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_SEARCH_FILTERS: SearchFilterValues = {
  fileType: 'all',
  dateFilter: 'all',
  dateFrom: '',
  dateTo: '',
};

export const FILE_TYPE_LABEL: Record<SearchFileTypeFilter, string> = {
  all: 'All types',
  pdf: 'PDF',
  txt: 'TXT',
  md: 'Markdown',
};

export const DATE_FILTER_LABEL: Record<SearchDateFilterOption, string> = {
  all: 'Any time',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  year: 'This year',
  custom: 'Custom range',
};

export const SORT_LABEL: Record<SearchSortOption, string> = {
  relevance: 'Relevance',
  newest: 'Newest first',
  oldest: 'Oldest first',
};

export const FILE_TYPE_OPTIONS: SearchFileTypeFilter[] = ['all', 'pdf', 'txt', 'md'];
export const DATE_FILTER_OPTIONS: SearchDateFilterOption[] = [
  'all',
  '7d',
  '30d',
  '90d',
  'year',
  'custom',
];
export const SORT_OPTIONS: SearchSortOption[] = ['relevance', 'newest', 'oldest'];

export interface DateBounds {
  /** Inclusive start time in ms, or null for no lower bound. */
  start: number | null;
  /** Exclusive end time in ms, or null for no upper bound. */
  end: number | null;
}

function parseDateInput(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/** Start of the selected local day, or null when the input is empty or invalid. */
function startOfDay(value: string): number | null {
  const parts = parseDateInput(value);
  if (!parts) return null;
  return new Date(parts.year, parts.month - 1, parts.day).getTime();
}

/** Start of the day after the selected local day, or null when the input is invalid. */
function endOfDayExclusive(value: string): number | null {
  const parts = parseDateInput(value);
  if (!parts) return null;
  return new Date(parts.year, parts.month - 1, parts.day + 1).getTime();
}

/** Turn the selected date filter into numeric bounds for document dates. */
export function getDateBounds(
  values: Pick<SearchFilterValues, 'dateFilter' | 'dateFrom' | 'dateTo'>,
  now: Date = new Date(),
): DateBounds {
  switch (values.dateFilter) {
    case 'all':
      return { start: null, end: null };
    case '7d':
      return { start: now.getTime() - 7 * DAY_MS, end: null };
    case '30d':
      return { start: now.getTime() - 30 * DAY_MS, end: null };
    case '90d':
      return { start: now.getTime() - 90 * DAY_MS, end: null };
    case 'year':
      return { start: new Date(now.getFullYear(), 0, 1).getTime(), end: null };
    case 'custom':
      return { start: startOfDay(values.dateFrom), end: endOfDayExclusive(values.dateTo) };
  }
}

/** True when the document matches the file type and date filters. */
export function documentMatchesFilters(
  document: Pick<DocumentFile, 'kind' | 'addedAt'>,
  values: SearchFilterValues,
  now: Date = new Date(),
): boolean {
  if (values.fileType !== 'all' && document.kind !== values.fileType) return false;

  const { start, end } = getDateBounds(values, now);
  if (start === null && end === null) return true;

  const timestamp = Date.parse(document.addedAt);
  if (!Number.isFinite(timestamp)) return false;
  if (start !== null && timestamp < start) return false;
  if (end !== null && timestamp >= end) return false;
  return true;
}

/** Keep only matches whose document matches the filters. Input order is kept. */
export function filterMatches<T extends { document: Pick<DocumentFile, 'kind' | 'addedAt'> }>(
  matches: T[],
  values: SearchFilterValues,
  now: Date = new Date(),
): T[] {
  return matches.filter((match) => documentMatchesFilters(match.document, values, now));
}

/**
 * Sort matches by relevance (keep the search ranking), newest document date
 * or oldest document date. The input array is not changed. Documents with an
 * invalid date are placed last, and equal dates keep the relevance order.
 */
export function sortMatches(matches: SearchMatch[], sort: SearchSortOption): SearchMatch[] {
  if (sort === 'relevance') return [...matches];

  const entries = matches.map((match, index) => {
    const parsed = Date.parse(match.document.addedAt);
    return { match, index, time: Number.isFinite(parsed) ? parsed : null };
  });

  entries.sort((a, b) => {
    if (a.time === null && b.time === null) return a.index - b.index;
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    if (a.time !== b.time) return sort === 'newest' ? b.time - a.time : a.time - b.time;
    return a.index - b.index;
  });

  return entries.map((entry) => entry.match);
}

export interface LoadMoreSlice<T> {
  items: T[];
  shown: number;
  total: number;
  hasMore: boolean;
}

/** Take the first visibleCount items for load-more rendering. */
export function sliceForLoadMore<T>(items: T[], visibleCount: number): LoadMoreSlice<T> {
  const total = items.length;
  const safeCount = Number.isFinite(visibleCount)
    ? Math.max(0, Math.floor(visibleCount))
    : 0;
  const shown = Math.min(safeCount, total);
  return {
    items: items.slice(0, shown),
    shown,
    total,
    hasMore: shown < total,
  };
}

/** Next visible count after one Load more click, capped at the total. */
export function nextVisibleCount(
  current: number,
  total: number,
  step: number = PAGE_SIZE,
): number {
  const safeCurrent = Number.isFinite(current) ? Math.max(0, Math.floor(current)) : 0;
  const safeStep = Number.isFinite(step) ? Math.max(1, Math.floor(step)) : PAGE_SIZE;
  return Math.min(Math.max(0, total), safeCurrent + safeStep);
}

/** True when a file type or date filter is active. */
export function isFilterActive(values: SearchFilterValues): boolean {
  return values.fileType !== 'all' || values.dateFilter !== 'all';
}
