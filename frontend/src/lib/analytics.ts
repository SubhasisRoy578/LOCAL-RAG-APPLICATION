import type {
  DocumentFile,
  FileKind,
  SearchHistoryEntry,
  Workspace,
} from '@/types';
import type { StoredContentSummary } from '@/lib/db';
import { queryTerms } from '@/lib/bm25';

/** Local storage key for analytics activity. Data stays in this browser. */
export const ANALYTICS_KEY = 'localrag.analytics';
export const ANALYTICS_BACKUP_KEY = `${ANALYTICS_KEY}.backup`;
/** Window event fired after a new activity event is saved. */
export const ANALYTICS_CHANGED_EVENT = 'localrag:analytics-changed';
/** Maximum number of activity events kept in this browser. */
export const MAX_ANALYTICS_EVENTS = 500;
export const MAX_TRACKED_QUERY_LENGTH = 300;
/** Number of days in the search activity chart. */
export const SEARCH_ACTIVITY_DAYS = 14;
/** Number of days counted as recent search activity. */
export const SEARCH_RECENT_DAYS = 7;

export type SearchScopeKind = 'all' | 'workspace' | 'document' | 'documents';

export interface SearchAnalyticsEvent {
  type: 'search';
  at: string;
  query: string;
  durationMs: number;
  resultCount: number;
  scope: SearchScopeKind;
}

export interface DocumentProcessAnalyticsEvent {
  type: 'document-process';
  at: string;
  durationMs: number;
  ok: boolean;
  chunks: number;
  kind: FileKind;
}

export interface EmbeddingAnalyticsEvent {
  type: 'embedding';
  at: string;
  durationMs: number;
  ok: boolean;
  chunks: number;
}

export type AnalyticsEvent =
  | SearchAnalyticsEvent
  | DocumentProcessAnalyticsEvent
  | EmbeddingAnalyticsEvent;

export type NewAnalyticsEvent =
  | Omit<SearchAnalyticsEvent, 'at'>
  | Omit<DocumentProcessAnalyticsEvent, 'at'>
  | Omit<EmbeddingAnalyticsEvent, 'at'>;

const FILE_KINDS: FileKind[] = ['pdf', 'txt', 'md'];
const SEARCH_SCOPES: SearchScopeKind[] = ['all', 'workspace', 'document', 'documents'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function nonNegativeInteger(value: unknown): number | null {
  const number = nonNegativeNumber(value);
  if (number === null || !Number.isInteger(number)) return null;
  return number;
}

function validTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return Number.isNaN(Date.parse(value)) ? null : value;
}

/** Accept only well-formed activity events. Broken entries are dropped. */
export function sanitizeAnalyticsEvents(value: unknown): AnalyticsEvent[] {
  if (!Array.isArray(value)) return [];
  const events: AnalyticsEvent[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const at = validTimestamp(item.at);
    const durationMs = nonNegativeNumber(item.durationMs);
    if (!at || durationMs === null) continue;
    if (item.type === 'search') {
      const query = typeof item.query === 'string' ? item.query.trim() : '';
      const resultCount = nonNegativeInteger(item.resultCount);
      const scope = SEARCH_SCOPES.find((kind) => kind === item.scope);
      if (!query || resultCount === null || !scope) continue;
      events.push({
        type: 'search',
        at,
        query: query.slice(0, MAX_TRACKED_QUERY_LENGTH),
        durationMs,
        resultCount,
        scope,
      });
      continue;
    }
    if (item.type === 'document-process') {
      const chunks = nonNegativeInteger(item.chunks);
      const kind = FILE_KINDS.find((candidate) => candidate === item.kind);
      if (chunks === null || !kind || typeof item.ok !== 'boolean') continue;
      events.push({
        type: 'document-process',
        at,
        durationMs,
        ok: item.ok,
        chunks,
        kind,
      });
      continue;
    }
    if (item.type === 'embedding') {
      const chunks = nonNegativeInteger(item.chunks);
      if (chunks === null || typeof item.ok !== 'boolean') continue;
      events.push({ type: 'embedding', at, durationMs, ok: item.ok, chunks });
    }
  }
  return events.slice(-MAX_ANALYTICS_EVENTS);
}

function backupRawAnalytics(raw: string): void {
  if (!raw.trim()) return;
  try {
    localStorage.setItem(ANALYTICS_BACKUP_KEY, raw);
  } catch {
    // Backup is best effort. The original value stays in place.
  }
}

/** Read local activity events. Damaged data is backed up before reset. */
export function loadAnalyticsEvents(): AnalyticsEvent[] {
  try {
    const raw = localStorage.getItem(ANALYTICS_KEY);
    if (raw === null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      backupRawAnalytics(raw);
      return [];
    }
    if (!Array.isArray(parsed)) {
      backupRawAnalytics(raw);
      return [];
    }
    return sanitizeAnalyticsEvents(parsed);
  } catch {
    return [];
  }
}

/** Write activity events to this browser. Returns false when storage fails. */
export function saveAnalyticsEvents(events: AnalyticsEvent[]): boolean {
  try {
    localStorage.setItem(ANALYTICS_KEY, JSON.stringify(sanitizeAnalyticsEvents(events)));
    return true;
  } catch {
    return false;
  }
}

/**
 * Add one activity event with the current time. The event list is capped.
 * Storage errors are ignored so the action in the app still works.
 */
export function recordAnalyticsEvent(
  input: NewAnalyticsEvent,
  now: Date = new Date(),
): AnalyticsEvent | null {
  const candidate: unknown = { ...input, at: now.toISOString() };
  const events = sanitizeAnalyticsEvents([candidate]);
  const event = events[0];
  if (!event) return null;
  const next = [...loadAnalyticsEvents(), event].slice(-MAX_ANALYTICS_EVENTS);
  const saved = saveAnalyticsEvents(next);
  if (saved && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new Event(ANALYTICS_CHANGED_EVENT));
    } catch {
      // The page still reads fresh data on its next load.
    }
  }
  return event;
}

/** Remove all tracked activity events from this browser. */
export function clearAnalyticsEvents(): boolean {
  try {
    localStorage.removeItem(ANALYTICS_KEY);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Report calculations                                                 */
/* ------------------------------------------------------------------ */

export interface AnalyticsStorageInput {
  textBytes: number;
  chunkBytes: number;
  embeddingBytes: number;
  metadataBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
}

export interface AnalyticsInput {
  workspaces: Workspace[];
  documents: DocumentFile[];
  content: StoredContentSummary;
  events: AnalyticsEvent[];
  searchHistory: SearchHistoryEntry[];
  storage: AnalyticsStorageInput;
  now?: Date;
}

export type DocumentAnalyticsStatus = 'ready' | 'error' | 'unprocessed';

export interface AnalyticsDocumentRow {
  documentId: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  kind: FileKind;
  status: DocumentAnalyticsStatus;
  fileSizeBytes: number;
  pages: number | null;
  chunks: number;
  chunkCharacters: number;
  embeddings: number;
  validEmbeddings: number;
  /** Valid embeddings divided by saved chunks, or null when there are no chunks. */
  embeddingCoverage: number | null;
}

export interface AnalyticsWorkspaceRow {
  workspaceId: string;
  workspaceName: string;
  documentCount: number;
  readyCount: number;
  failedCount: number;
  chunkCount: number;
  validEmbeddingCount: number;
  fileSizeBytes: number;
}

export interface ProcessingAnalytics {
  ready: number;
  failed: number;
  notProcessed: number;
  successRate: number | null;
  failureRate: number | null;
  failureReasons: Array<{ message: string; count: number }>;
}

export interface EmbeddingAnalytics {
  storedEmbeddings: number;
  validEmbeddings: number;
  chunks: number;
  coverageRate: number | null;
  documentsEmbedded: number;
  documentsPartial: number;
  documentsMissing: number;
  documentsWithoutChunks: number;
  dimensions: number[];
  models: string[];
}

export interface ChunkAnalytics {
  total: number;
  characters: number;
  averageCharacters: number | null;
  smallestCharacters: number | null;
  largestCharacters: number | null;
  documentsWithChunks: number;
  averageChunksPerDocument: number | null;
  savedTexts: number;
}

export interface StorageCompositionItem {
  key: 'text' | 'chunks' | 'embeddings' | 'metadata';
  label: string;
  bytes: number;
  share: number;
}

export interface StorageAnalytics {
  textBytes: number;
  chunkBytes: number;
  embeddingBytes: number;
  metadataBytes: number;
  totalBytes: number;
  composition: StorageCompositionItem[];
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
  browserFreeBytes: number | null;
}

export interface SearchActivityItem {
  at: string;
  query: string;
  resultCount: number;
  durationMs: number | null;
  source: 'event' | 'history';
}

export interface SearchAnalytics {
  totalSearches: number;
  last7Days: number;
  averageResultCount: number | null;
  averageDurationMs: number | null;
  zeroResultCount: number;
  zeroResultRate: number | null;
  activityByDay: Array<{ date: string; count: number }>;
  topQueries: Array<{ query: string; count: number }>;
  topTopics: Array<{ term: string; count: number }>;
  recentSearches: Array<{ at: string; query: string; resultCount: number }>;
}

export interface IndexingRun {
  type: 'document-process' | 'embedding';
  at: string;
  durationMs: number;
  ok: boolean;
  chunks: number;
}

export interface IndexingAnalytics {
  processingRuns: number;
  processingSuccessRate: number | null;
  processingAverageMs: number | null;
  embeddingRuns: number;
  embeddingSuccessRate: number | null;
  embeddingAverageMs: number | null;
  embeddingChunksPerSecond: number | null;
  recentRuns: IndexingRun[];
}

export interface AnalyticsReport {
  generatedAt: string;
  summary: {
    workspaces: number;
    documents: number;
    savedTexts: number;
    chunks: number;
    storedEmbeddings: number;
    validEmbeddings: number;
    fileSizeBytes: number;
    totalStorageBytes: number;
  };
  documents: {
    total: number;
    byKind: Record<FileKind, number>;
    totalPages: number;
    totalCharacters: number;
    totalFileSizeBytes: number;
    processing: ProcessingAnalytics;
    embeddings: EmbeddingAnalytics;
    rows: AnalyticsDocumentRow[];
  };
  workspaces: {
    total: number;
    withDocuments: number;
    empty: number;
    rows: AnalyticsWorkspaceRow[];
  };
  chunks: ChunkAnalytics;
  storage: StorageAnalytics;
  search: SearchAnalytics;
  indexing: IndexingAnalytics;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function ratio(part: number, total: number): number | null {
  return total > 0 ? part / total : null;
}

function safeNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Merge search events and saved search history. A history entry with the same
 * query and time as an event is not counted twice.
 */
export function mergeSearchActivity(
  events: AnalyticsEvent[],
  history: SearchHistoryEntry[],
): SearchActivityItem[] {
  const items: SearchActivityItem[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (event.type !== 'search') continue;
    const time = Date.parse(event.at);
    if (Number.isNaN(time)) continue;
    seen.add(`${normalizeQuery(event.query)}|${time}`);
    items.push({
      at: event.at,
      query: event.query,
      resultCount: event.resultCount,
      durationMs: event.durationMs,
      source: 'event',
    });
  }
  for (const entry of history) {
    const query = entry.query.trim();
    if (!query) continue;
    const time = Date.parse(entry.searchedAt);
    if (Number.isNaN(time)) continue;
    const key = `${normalizeQuery(query)}|${time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      at: entry.searchedAt,
      query,
      resultCount: Math.max(0, Math.floor(entry.resultCount)),
      durationMs: null,
      source: 'history',
    });
  }
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function utcDayKey(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function searchAnalytics(
  events: AnalyticsEvent[],
  history: SearchHistoryEntry[],
  now: Date,
): SearchAnalytics {
  const merged = mergeSearchActivity(events, history);
  const searchEvents = events.filter(
    (event): event is SearchAnalyticsEvent => event.type === 'search',
  );
  const nowMs = now.getTime();
  const recentCutoff = nowMs - SEARCH_RECENT_DAYS * 24 * 60 * 60 * 1000;
  const last7Days = merged.filter((item) => Date.parse(item.at) >= recentCutoff).length;

  const activityByDay: Array<{ date: string; count: number }> = [];
  const dayCounts = new Map<string, number>();
  for (const item of merged) {
    const day = utcDayKey(item.at);
    dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
  }
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let offset = SEARCH_ACTIVITY_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(todayUtc - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    activityByDay.push({ date, count: dayCounts.get(date) ?? 0 });
  }

  const queryGroups = new Map<string, { query: string; count: number }>();
  for (const item of merged) {
    const key = normalizeQuery(item.query);
    const existing = queryGroups.get(key);
    if (existing) existing.count += 1;
    else queryGroups.set(key, { query: item.query.trim(), count: 1 });
  }
  const topQueries = [...queryGroups.values()]
    .sort((a, b) => b.count - a.count || a.query.localeCompare(b.query))
    .slice(0, 8);

  const topicCounts = new Map<string, number>();
  for (const item of merged) {
    for (const term of new Set(queryTerms(item.query))) {
      topicCounts.set(term, (topicCounts.get(term) ?? 0) + 1);
    }
  }
  const topTopics = [...topicCounts.entries()]
    .map(([term, count]) => ({ term, count }))
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
    .slice(0, 10);

  const resultCounts = merged.map((item) => item.resultCount);
  const durations = merged
    .map((item) => item.durationMs)
    .filter((value): value is number => value !== null);
  const zeroResultCount = merged.filter((item) => item.resultCount === 0).length;

  return {
    totalSearches: merged.length,
    last7Days,
    averageResultCount: average(resultCounts),
    averageDurationMs: average(durations.length > 0 ? durations : searchEvents.map((e) => e.durationMs)),
    zeroResultCount,
    zeroResultRate: ratio(zeroResultCount, merged.length),
    activityByDay,
    topQueries,
    topTopics,
    recentSearches: merged.slice(0, 8).map((item) => ({
      at: item.at,
      query: item.query,
      resultCount: item.resultCount,
    })),
  };
}

/** Build the analytics report from real stored data and tracked events. */
export function buildAnalyticsReport(input: AnalyticsInput): AnalyticsReport {
  const now = input.now ?? new Date();
  const workspaceNames = new Map(input.workspaces.map((workspace) => [workspace.id, workspace.name]));
  const contentByDocument = new Map(
    input.content.documents.map((stats) => [stats.documentId, stats]),
  );

  const rows: AnalyticsDocumentRow[] = input.documents
    .map((document): AnalyticsDocumentRow => {
      const stats = contentByDocument.get(document.id);
      const chunks = stats?.chunkCount ?? 0;
      const validEmbeddings = Math.min(stats?.validEmbeddingCount ?? 0, chunks);
      const status: DocumentAnalyticsStatus =
        document.status === 'ready'
          ? 'ready'
          : document.status === 'error'
            ? 'error'
            : 'unprocessed';
      return {
        documentId: document.id,
        name: document.name,
        workspaceId: document.workspaceId,
        workspaceName: workspaceNames.get(document.workspaceId) ?? 'Unknown workspace',
        kind: document.kind,
        status,
        fileSizeBytes: safeNonNegative(document.size),
        pages: typeof document.pageCount === 'number' ? document.pageCount : null,
        chunks,
        chunkCharacters: stats?.chunkCharacters ?? 0,
        embeddings: stats?.embeddingCount ?? 0,
        validEmbeddings,
        embeddingCoverage: chunks > 0 ? validEmbeddings / chunks : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.documentId.localeCompare(b.documentId));

  const byKind: Record<FileKind, number> = { pdf: 0, txt: 0, md: 0 };
  let totalPages = 0;
  let totalFileSizeBytes = 0;
  for (const row of rows) {
    byKind[row.kind] += 1;
    totalPages += row.pages ?? 0;
    totalFileSizeBytes += row.fileSizeBytes;
  }
  const readyRows = rows.filter((row) => row.status === 'ready');
  const failedRows = rows.filter((row) => row.status === 'error');
  const notProcessedRows = rows.filter((row) => row.status === 'unprocessed');
  const totalWithResult = readyRows.length + failedRows.length;

  const failureCounts = new Map<string, number>();
  for (const document of input.documents) {
    if (document.status !== 'error') continue;
    const message = (document.error ?? '').trim() || 'No error message was saved.';
    failureCounts.set(message, (failureCounts.get(message) ?? 0) + 1);
  }
  const failureReasons = [...failureCounts.entries()]
    .map(([message, count]) => ({ message, count }))
    .sort((a, b) => b.count - a.count || a.message.localeCompare(b.message))
    .slice(0, 5);

  const processing: ProcessingAnalytics = {
    ready: readyRows.length,
    failed: failedRows.length,
    notProcessed: notProcessedRows.length,
    successRate: ratio(readyRows.length, totalWithResult),
    failureRate: ratio(failedRows.length, totalWithResult),
    failureReasons,
  };

  const chunkTotal = safeNonNegative(input.content.chunkCount);
  const validEmbeddings = Math.min(safeNonNegative(input.content.validEmbeddingCount), chunkTotal);
  const embeddings: EmbeddingAnalytics = {
    storedEmbeddings: safeNonNegative(input.content.embeddingCount),
    validEmbeddings,
    chunks: chunkTotal,
    coverageRate: ratio(validEmbeddings, chunkTotal),
    documentsEmbedded: readyRows.filter(
      (row) => row.chunks > 0 && row.validEmbeddings >= row.chunks,
    ).length,
    documentsPartial: readyRows.filter(
      (row) => row.chunks > 0 && row.validEmbeddings > 0 && row.validEmbeddings < row.chunks,
    ).length,
    documentsMissing: readyRows.filter(
      (row) => row.chunks > 0 && row.validEmbeddings === 0,
    ).length,
    documentsWithoutChunks: readyRows.filter((row) => row.chunks === 0).length,
    dimensions: [...input.content.embeddingDimensions].sort((a, b) => a - b),
    models: [...input.content.embeddingModels].sort(),
  };

  const workspaceRows: AnalyticsWorkspaceRow[] = input.workspaces
    .map((workspace): AnalyticsWorkspaceRow => {
      const workspaceDocuments = rows.filter((row) => row.workspaceId === workspace.id);
      return {
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        documentCount: workspaceDocuments.length,
        readyCount: workspaceDocuments.filter((row) => row.status === 'ready').length,
        failedCount: workspaceDocuments.filter((row) => row.status === 'error').length,
        chunkCount: workspaceDocuments.reduce((sum, row) => sum + row.chunks, 0),
        validEmbeddingCount: workspaceDocuments.reduce(
          (sum, row) => sum + row.validEmbeddings,
          0,
        ),
        fileSizeBytes: workspaceDocuments.reduce((sum, row) => sum + row.fileSizeBytes, 0),
      };
    })
    .sort((a, b) => a.workspaceName.localeCompare(b.workspaceName));
  const withDocuments = workspaceRows.filter((row) => row.documentCount > 0).length;

  let smallestChunkCharacters: number | null = null;
  let largestChunkCharacters: number | null = null;
  for (const stats of input.content.documents) {
    if (stats.minChunkCharacters !== null) {
      smallestChunkCharacters =
        smallestChunkCharacters === null
          ? stats.minChunkCharacters
          : Math.min(smallestChunkCharacters, stats.minChunkCharacters);
    }
    if (stats.maxChunkCharacters !== null) {
      largestChunkCharacters =
        largestChunkCharacters === null
          ? stats.maxChunkCharacters
          : Math.max(largestChunkCharacters, stats.maxChunkCharacters);
    }
  }
  const documentsWithChunks = rows.filter((row) => row.chunks > 0).length;
  const chunkAnalytics: ChunkAnalytics = {
    total: chunkTotal,
    characters: safeNonNegative(input.content.chunkCharacters),
    averageCharacters:
      chunkTotal > 0 ? safeNonNegative(input.content.chunkCharacters) / chunkTotal : null,
    smallestCharacters: smallestChunkCharacters,
    largestCharacters: largestChunkCharacters,
    documentsWithChunks,
    averageChunksPerDocument:
      documentsWithChunks > 0 ? chunkTotal / documentsWithChunks : null,
    savedTexts: safeNonNegative(input.content.textCount),
  };

  const textBytes = safeNonNegative(input.storage.textBytes);
  const chunkBytes = safeNonNegative(input.storage.chunkBytes);
  const embeddingBytes = safeNonNegative(input.storage.embeddingBytes);
  const metadataBytes = safeNonNegative(input.storage.metadataBytes);
  const totalBytes = textBytes + chunkBytes + embeddingBytes + metadataBytes;
  const share = (bytes: number) => (totalBytes > 0 ? bytes / totalBytes : 0);
  const browserUsageBytes = input.storage.browserUsageBytes;
  const browserQuotaBytes = input.storage.browserQuotaBytes;
  const storage: StorageAnalytics = {
    textBytes,
    chunkBytes,
    embeddingBytes,
    metadataBytes,
    totalBytes,
    composition: [
      { key: 'text', label: 'Saved text', bytes: textBytes, share: share(textBytes) },
      { key: 'chunks', label: 'Chunks', bytes: chunkBytes, share: share(chunkBytes) },
      {
        key: 'embeddings',
        label: 'Embeddings',
        bytes: embeddingBytes,
        share: share(embeddingBytes),
      },
      { key: 'metadata', label: 'Metadata', bytes: metadataBytes, share: share(metadataBytes) },
    ],
    browserUsageBytes,
    browserQuotaBytes,
    browserFreeBytes:
      browserUsageBytes !== null && browserQuotaBytes !== null
        ? Math.max(0, browserQuotaBytes - browserUsageBytes)
        : null,
  };

  const search = searchAnalytics(input.events, input.searchHistory, now);

  const processEvents = input.events.filter(
    (event): event is DocumentProcessAnalyticsEvent => event.type === 'document-process',
  );
  const okProcessEvents = processEvents.filter((event) => event.ok);
  const embeddingEvents = input.events.filter(
    (event): event is EmbeddingAnalyticsEvent => event.type === 'embedding',
  );
  const okEmbeddingEvents = embeddingEvents.filter((event) => event.ok);
  const embeddingRunChunks = okEmbeddingEvents.reduce((sum, event) => sum + event.chunks, 0);
  const embeddingRunMs = okEmbeddingEvents.reduce((sum, event) => sum + event.durationMs, 0);
  const recentRuns: IndexingRun[] = input.events
    .filter(
      (event): event is DocumentProcessAnalyticsEvent | EmbeddingAnalyticsEvent =>
        event.type !== 'search',
    )
    .map((event) => ({
      type: event.type,
      at: event.at,
      durationMs: event.durationMs,
      ok: event.ok,
      chunks: event.chunks,
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 10);
  const indexing: IndexingAnalytics = {
    processingRuns: processEvents.length,
    processingSuccessRate: ratio(okProcessEvents.length, processEvents.length),
    processingAverageMs: average(okProcessEvents.map((event) => event.durationMs)),
    embeddingRuns: embeddingEvents.length,
    embeddingSuccessRate: ratio(okEmbeddingEvents.length, embeddingEvents.length),
    embeddingAverageMs: average(okEmbeddingEvents.map((event) => event.durationMs)),
    embeddingChunksPerSecond:
      embeddingRunMs > 0 ? embeddingRunChunks / (embeddingRunMs / 1000) : null,
    recentRuns,
  };

  return {
    generatedAt: now.toISOString(),
    summary: {
      workspaces: input.workspaces.length,
      documents: input.documents.length,
      savedTexts: chunkAnalytics.savedTexts,
      chunks: chunkTotal,
      storedEmbeddings: embeddings.storedEmbeddings,
      validEmbeddings,
      fileSizeBytes: totalFileSizeBytes,
      totalStorageBytes: totalBytes,
    },
    documents: {
      total: input.documents.length,
      byKind,
      totalPages,
      totalCharacters: safeNonNegative(input.content.chunkCharacters),
      totalFileSizeBytes,
      processing,
      embeddings,
      rows,
    },
    workspaces: {
      total: input.workspaces.length,
      withDocuments,
      empty: workspaceRows.length - withDocuments,
      rows: workspaceRows,
    },
    chunks: chunkAnalytics,
    storage,
    search,
    indexing,
  };
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

function csvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(cells: Array<string | number>): string {
  return cells.map(csvCell).join(',');
}

function csvNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  return String(Math.round(value * 10000) / 10000);
}

function csvPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '';
  return (rate * 100).toFixed(2);
}

/**
 * Build a CSV with one row per metric: section, metric, label, value.
 * All numbers come from the measured report.
 */
export function buildAnalyticsCsv(report: AnalyticsReport): string {
  const lines: string[] = [csvRow(['section', 'metric', 'label', 'value'])];
  const add = (section: string, metric: string, label: string, value: string | number) => {
    lines.push(csvRow([section, metric, label, value]));
  };

  add('summary', 'workspaces', '', report.summary.workspaces);
  add('summary', 'documents', '', report.summary.documents);
  add('summary', 'saved_texts', '', report.summary.savedTexts);
  add('summary', 'chunks', '', report.summary.chunks);
  add('summary', 'stored_embeddings', '', report.summary.storedEmbeddings);
  add('summary', 'valid_embeddings', '', report.summary.validEmbeddings);
  add('summary', 'file_size_bytes', '', report.summary.fileSizeBytes);
  add('summary', 'total_storage_bytes', '', report.summary.totalStorageBytes);

  add('documents', 'file_type', 'PDF', report.documents.byKind.pdf);
  add('documents', 'file_type', 'TXT', report.documents.byKind.txt);
  add('documents', 'file_type', 'Markdown', report.documents.byKind.md);
  add('documents', 'total_pages', '', report.documents.totalPages);
  add('documents', 'total_characters', '', report.documents.totalCharacters);
  add('documents', 'total_file_size_bytes', '', report.documents.totalFileSizeBytes);

  for (const row of report.documents.rows) {
    add('document', 'status', row.name, row.status);
    add('document', 'chunks', row.name, row.chunks);
    add('document', 'characters', row.name, row.chunkCharacters);
    add('document', 'embeddings', row.name, row.embeddings);
    add('document', 'valid_embeddings', row.name, row.validEmbeddings);
    add('document', 'embedding_coverage_percent', row.name, csvPercent(row.embeddingCoverage));
    add('document', 'file_size_bytes', row.name, row.fileSizeBytes);
  }

  const processing = report.documents.processing;
  add('processing', 'ready', '', processing.ready);
  add('processing', 'failed', '', processing.failed);
  add('processing', 'not_processed', '', processing.notProcessed);
  add('processing', 'success_rate_percent', '', csvPercent(processing.successRate));
  add('processing', 'failure_rate_percent', '', csvPercent(processing.failureRate));
  for (const reason of processing.failureReasons) {
    add('processing_failure', 'documents', reason.message, reason.count);
  }

  const embeddings = report.documents.embeddings;
  add('embeddings', 'stored_embeddings', '', embeddings.storedEmbeddings);
  add('embeddings', 'valid_embeddings', '', embeddings.validEmbeddings);
  add('embeddings', 'chunks', '', embeddings.chunks);
  add('embeddings', 'coverage_percent', '', csvPercent(embeddings.coverageRate));
  add('embeddings', 'documents_embedded', '', embeddings.documentsEmbedded);
  add('embeddings', 'documents_partial', '', embeddings.documentsPartial);
  add('embeddings', 'documents_missing', '', embeddings.documentsMissing);
  add('embeddings', 'documents_without_chunks', '', embeddings.documentsWithoutChunks);
  add('embeddings', 'dimensions', '', embeddings.dimensions.join(' '));
  add('embeddings', 'models', '', embeddings.models.join(' '));

  for (const workspace of report.workspaces.rows) {
    add('workspace', 'documents', workspace.workspaceName, workspace.documentCount);
    add('workspace', 'ready_documents', workspace.workspaceName, workspace.readyCount);
    add('workspace', 'failed_documents', workspace.workspaceName, workspace.failedCount);
    add('workspace', 'chunks', workspace.workspaceName, workspace.chunkCount);
    add('workspace', 'valid_embeddings', workspace.workspaceName, workspace.validEmbeddingCount);
    add('workspace', 'file_size_bytes', workspace.workspaceName, workspace.fileSizeBytes);
  }

  const chunks = report.chunks;
  add('chunks', 'total', '', chunks.total);
  add('chunks', 'characters', '', chunks.characters);
  add('chunks', 'average_characters', '', csvNumber(chunks.averageCharacters));
  add('chunks', 'smallest_characters', '', csvNumber(chunks.smallestCharacters));
  add('chunks', 'largest_characters', '', csvNumber(chunks.largestCharacters));
  add('chunks', 'documents_with_chunks', '', chunks.documentsWithChunks);
  add('chunks', 'average_chunks_per_document', '', csvNumber(chunks.averageChunksPerDocument));
  add('chunks', 'saved_texts', '', chunks.savedTexts);

  const storage = report.storage;
  add('storage', 'text_bytes', '', storage.textBytes);
  add('storage', 'chunk_bytes', '', storage.chunkBytes);
  add('storage', 'embedding_bytes', '', storage.embeddingBytes);
  add('storage', 'metadata_bytes', '', storage.metadataBytes);
  add('storage', 'total_bytes', '', storage.totalBytes);
  add('storage', 'browser_usage_bytes', '', storage.browserUsageBytes ?? '');
  add('storage', 'browser_quota_bytes', '', storage.browserQuotaBytes ?? '');
  add('storage', 'browser_free_bytes', '', storage.browserFreeBytes ?? '');
  for (const item of storage.composition) {
    add('storage_share', 'share_percent', item.label, csvPercent(item.share));
    add('storage_share', 'bytes', item.label, item.bytes);
  }

  const search = report.search;
  add('search', 'total_searches', '', search.totalSearches);
  add('search', 'last_7_days', '', search.last7Days);
  add('search', 'average_result_count', '', csvNumber(search.averageResultCount));
  add('search', 'average_duration_ms', '', csvNumber(search.averageDurationMs));
  add('search', 'zero_result_searches', '', search.zeroResultCount);
  add('search', 'zero_result_rate_percent', '', csvPercent(search.zeroResultRate));
  for (const day of search.activityByDay) {
    add('search_activity', 'searches', day.date, day.count);
  }
  for (const query of search.topQueries) {
    add('top_query', 'searches', query.query, query.count);
  }
  for (const topic of search.topTopics) {
    add('top_topic', 'searches', topic.term, topic.count);
  }

  const indexing = report.indexing;
  add('indexing', 'processing_runs', '', indexing.processingRuns);
  add('indexing', 'processing_success_rate_percent', '', csvPercent(indexing.processingSuccessRate));
  add('indexing', 'processing_average_ms', '', csvNumber(indexing.processingAverageMs));
  add('indexing', 'embedding_runs', '', indexing.embeddingRuns);
  add('indexing', 'embedding_success_rate_percent', '', csvPercent(indexing.embeddingSuccessRate));
  add('indexing', 'embedding_average_ms', '', csvNumber(indexing.embeddingAverageMs));
  add(
    'indexing',
    'embedding_chunks_per_second',
    '',
    csvNumber(indexing.embeddingChunksPerSecond),
  );
  for (const run of indexing.recentRuns) {
    add('indexing_run', 'duration_ms', `${run.type} ${run.at}`, csvNumber(run.durationMs));
    add('indexing_run', 'result', `${run.type} ${run.at}`, run.ok ? 'ok' : 'failed');
    add('indexing_run', 'chunks', `${run.type} ${run.at}`, run.chunks);
  }

  return `${lines.join('\n')}\n`;
}

/** Build a JSON export with every number and record in the report. */
export function buildAnalyticsJson(report: AnalyticsReport): string {
  return `${JSON.stringify({ format: 'localrag-analytics', version: 1, ...report }, null, 2)}\n`;
}

/** Prepare the file name for an analytics export. */
export function analyticsFileName(
  format: 'csv' | 'json',
  now: Date = new Date(),
): string {
  return `localrag-analytics-${now.toISOString().slice(0, 10)}.${format}`;
}
