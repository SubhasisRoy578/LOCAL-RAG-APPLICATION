import type {
  SearchDateFilterOption,
  SearchFileTypeFilter,
  SearchHistoryEntry,
  SearchSortOption,
} from '@/types';
import { DATE_FILTER_OPTIONS, FILE_TYPE_OPTIONS, SORT_OPTIONS } from '@/lib/searchFilters';

/** Local storage key for search history. Data stays in this browser. */
export const SEARCH_HISTORY_KEY = 'localrag.searchHistory';

/** Maximum number of saved searches. */
export const MAX_SEARCH_HISTORY = 20;

export interface NewSearchHistoryEntry {
  query: string;
  workspaceId: string;
  documentId: string;
  documentIds?: string[];
  fileType: SearchFileTypeFilter;
  dateFilter: SearchDateFilterOption;
  dateFrom: string;
  dateTo: string;
  sort: SearchSortOption;
  resultCount: number;
}

function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function isFileTypeFilter(value: unknown): value is SearchFileTypeFilter {
  return typeof value === 'string' && FILE_TYPE_OPTIONS.includes(value as SearchFileTypeFilter);
}

function isDateFilter(value: unknown): value is SearchDateFilterOption {
  return typeof value === 'string' && DATE_FILTER_OPTIONS.includes(value as SearchDateFilterOption);
}

function isSortOption(value: unknown): value is SearchSortOption {
  return typeof value === 'string' && SORT_OPTIONS.includes(value as SearchSortOption);
}

function sanitizeDocumentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !ids.includes(item)) ids.push(item);
  }
  return ids;
}

/** Accept only well-formed history entries; older or broken data is dropped. */
export function sanitizeSearchHistory(value: unknown): SearchHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: SearchHistoryEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const query = asString(record.query).trim();
    const id = asString(record.id);
    if (!query || !id) continue;
    const dateFilter = isDateFilter(record.dateFilter) ? record.dateFilter : 'all';
    const resultCount =
      typeof record.resultCount === 'number' && Number.isFinite(record.resultCount)
        ? Math.max(0, Math.floor(record.resultCount))
        : 0;
    const documentIds = sanitizeDocumentIds(record.documentIds);
    entries.push({
      id,
      query,
      workspaceId: asString(record.workspaceId, 'all') || 'all',
      documentId: asString(record.documentId, 'all') || 'all',
      ...(documentIds.length > 0 ? { documentIds } : {}),
      fileType: isFileTypeFilter(record.fileType) ? record.fileType : 'all',
      dateFilter,
      dateFrom: dateFilter === 'custom' ? asString(record.dateFrom) : '',
      dateTo: dateFilter === 'custom' ? asString(record.dateTo) : '',
      sort: isSortOption(record.sort) ? record.sort : 'relevance',
      searchedAt: asString(record.searchedAt),
      resultCount,
    });
    if (entries.length >= MAX_SEARCH_HISTORY) break;
  }
  return entries;
}

function backupRawHistory(raw: string): void {
  if (!raw.trim()) return;
  try {
    localStorage.setItem(`${SEARCH_HISTORY_KEY}.backup`, raw);
  } catch {
    // Backup is best effort. The original value stays in place.
  }
}

/** Read saved searches from this browser. Returns an empty list on any error. */
export function loadSearchHistory(): SearchHistoryEntry[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (raw === null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      backupRawHistory(raw);
      return [];
    }
    if (!Array.isArray(parsed)) {
      backupRawHistory(raw);
      return [];
    }
    return sanitizeSearchHistory(parsed);
  } catch {
    return [];
  }
}

/** Write saved searches to this browser. Storage errors are ignored. */
export function saveSearchHistory(entries: SearchHistoryEntry[]): void {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(entries.slice(0, MAX_SEARCH_HISTORY)));
  } catch {
    // Storage can be full or disabled. The history still works in memory.
  }
}

function dedupeKey(entry: {
  query: string;
  workspaceId: string;
  documentId: string;
  documentIds?: string[];
  fileType: SearchFileTypeFilter;
  dateFilter: SearchDateFilterOption;
  dateFrom: string;
  dateTo: string;
}): string {
  return [
    entry.query.trim().toLowerCase().replace(/\s+/g, ' '),
    entry.workspaceId,
    entry.documentId,
    [...(entry.documentIds ?? [])].sort().join(','),
    entry.fileType,
    entry.dateFilter,
    entry.dateFilter === 'custom' ? entry.dateFrom : '',
    entry.dateFilter === 'custom' ? entry.dateTo : '',
  ].join('\u0000');
}

/**
 * Add a new search at the top of the history. A search with the same words
 * and filters is moved to the top and updated. The list is capped.
 */
export function addSearchHistory(
  entries: SearchHistoryEntry[],
  input: NewSearchHistoryEntry,
  now: Date = new Date(),
): SearchHistoryEntry[] {
  const query = input.query.trim();
  if (!query) return entries;
  const documentIds = sanitizeDocumentIds(input.documentIds);
  const entry: SearchHistoryEntry = {
    id: createId(),
    query,
    workspaceId: input.workspaceId || 'all',
    documentId: input.documentId || 'all',
    ...(documentIds.length > 0 ? { documentIds } : {}),
    fileType: input.fileType,
    dateFilter: input.dateFilter,
    dateFrom: input.dateFilter === 'custom' ? input.dateFrom : '',
    dateTo: input.dateFilter === 'custom' ? input.dateTo : '',
    sort: input.sort,
    searchedAt: now.toISOString(),
    resultCount: Math.max(0, Math.floor(input.resultCount)),
  };
  const key = dedupeKey(entry);
  const rest = entries.filter((item) => dedupeKey(item) !== key);
  return [entry, ...rest].slice(0, MAX_SEARCH_HISTORY);
}

export function removeSearchHistory(
  entries: SearchHistoryEntry[],
  id: string,
): SearchHistoryEntry[] {
  return entries.filter((entry) => entry.id !== id);
}
