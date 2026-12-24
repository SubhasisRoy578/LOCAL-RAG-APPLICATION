import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import { BarList } from '@/components/analytics/BarList';
import { ColumnChart } from '@/components/analytics/ColumnChart';
import {
  AnalyticsIcon,
  DatabaseIcon,
  DocumentIcon,
  DownloadIcon,
  InfoIcon,
  LayersIcon,
  RefreshIcon,
  SearchIcon,
  WorkspaceIcon,
} from '@/components/icons';
import { useApp } from '@/context/AppContext';
import {
  ANALYTICS_CHANGED_EVENT,
  analyticsFileName,
  buildAnalyticsCsv,
  buildAnalyticsJson,
  buildAnalyticsReport,
  loadAnalyticsEvents,
  type AnalyticsReport,
  type IndexingRun,
} from '@/lib/analytics';
import { getAnalyticsContentSummary } from '@/lib/db';
import { downloadTextFile } from '@/lib/download';
import { describeStorageError } from '@/lib/storageErrors';
import { loadSearchHistory } from '@/lib/searchHistory';
import {
  estimateBrowserStorage,
  formatStorageSize,
  getLocalStorageUsageBytes,
} from '@/lib/storageUsage';

const SEGMENT_COLORS = ['bg-indigo-500', 'bg-sky-500', 'bg-violet-500', 'bg-amber-400'];

interface ExportNotice {
  tone: 'success' | 'error';
  text: string;
}

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString();
}

function formatDecimal(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}

function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—';
  return `${(rate * 100).toFixed(1).replace(/\.0$/, '')}%`;
}

function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function runTypeLabel(type: IndexingRun['type']): string {
  return type === 'document-process' ? 'Document processing' : 'Embeddings';
}

function EmptyText({ children }: { children: ReactNode }) {
  return <p className="text-[13px] leading-6 text-slate-500">{children}</p>;
}

export function AnalyticsPage() {
  const { workspaces, documents } = useApp();
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<ExportNotice | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        const [content, estimate] = await Promise.all([
          getAnalyticsContentSummary(),
          estimateBrowserStorage(),
        ]);
        if (!active) return;
        const next = buildAnalyticsReport({
          workspaces,
          documents,
          content,
          events: loadAnalyticsEvents(),
          searchHistory: loadSearchHistory(),
          storage: {
            textBytes: content.textBytes,
            chunkBytes: content.chunkBytes,
            embeddingBytes: content.embeddingBytes,
            metadataBytes: getLocalStorageUsageBytes(),
            browserUsageBytes: estimate.usageBytes,
            browserQuotaBytes: estimate.quotaBytes,
          },
        });
        if (!active) return;
        setReport(next);
        setError(null);
      } catch (error) {
        if (active) {
          setError(
            describeStorageError(
              error,
              'Analytics could not be read from this browser. Check storage and try again.',
            ),
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [workspaces, documents, refreshTick]);

  useEffect(() => {
    const onChange = () => {
      setLoading(true);
      setRefreshTick((value) => value + 1);
    };
    window.addEventListener(ANALYTICS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(ANALYTICS_CHANGED_EVENT, onChange);
  }, []);

  const handleRefresh = () => {
    setLoading(true);
    setRefreshTick((value) => value + 1);
  };

  const handleExport = (format: 'csv' | 'json') => {
    if (!report) return;
    try {
      const filename = analyticsFileName(format, new Date(report.generatedAt));
      const text = format === 'csv' ? buildAnalyticsCsv(report) : buildAnalyticsJson(report);
      downloadTextFile(filename, text, format === 'csv' ? 'text/csv' : 'application/json');
      setExportNotice({ tone: 'success', text: `${filename} was saved.` });
    } catch {
      setExportNotice({ tone: 'error', text: 'The analytics could not be exported. Try again.' });
    }
  };

  const search = report?.search ?? null;
  const indexing = report?.indexing ?? null;
  const processing = report?.documents.processing ?? null;
  const embeddings = report?.documents.embeddings ?? null;
  const storage = report?.storage ?? null;

  const coverageRows = report
    ? report.documents.rows
        .filter((row) => row.chunks > 0)
        .sort(
          (a, b) =>
            (a.embeddingCoverage ?? 0) - (b.embeddingCoverage ?? 0) ||
            a.name.localeCompare(b.name),
        )
    : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics"
        description="See how your local documents, storage and searches are used. Every number comes from data saved in this browser."
        action={
          <>
            <Button variant="secondary" onClick={handleRefresh} disabled={loading}>
              <RefreshIcon className="h-4 w-4" />
              Refresh
            </Button>
            <Button
              variant="secondary"
              onClick={() => handleExport('csv')}
              disabled={!report}
            >
              <DownloadIcon className="h-4 w-4" />
              Export CSV
            </Button>
            <Button
              variant="secondary"
              onClick={() => handleExport('json')}
              disabled={!report}
            >
              <DownloadIcon className="h-4 w-4" />
              Export JSON
            </Button>
          </>
        }
      />

      <div className="ui-info-panel flex items-start gap-3.5 p-4 sm:p-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
          <InfoIcon className="h-[18px] w-[18px]" />
        </div>
        <p className="text-[13px] leading-6 text-slate-600 sm:text-sm">
          Searches, document processing and embedding runs add a small event to this browser.
          LocalRAG calculates the charts and rates from those events and from your saved
          documents, chunks, embeddings and storage. No analytics are sent to a server.
        </p>
      </div>

      {exportNotice && <Notice tone={exportNotice.tone}>{exportNotice.text}</Notice>}

      {!report && loading && (
        <Card className="p-6" role="status">
          <p className="text-sm text-slate-500">Reading local data…</p>
        </Card>
      )}

      {!report && !loading && error && (
        <Notice
          tone="error"
          action={
            <Button variant="secondary" size="sm" onClick={handleRefresh}>
              Try again
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {report && processing && embeddings && storage && search && indexing && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Documents"
              value={formatNumber(report.documents.total)}
              hint={`${processing.ready} ready · ${processing.failed} failed · ${processing.notProcessed} not processed`}
              icon={<DocumentIcon className="h-5 w-5" />}
              tone="sky"
            />
            <StatCard
              label="Workspaces"
              value={formatNumber(report.workspaces.total)}
              hint={`${report.workspaces.withDocuments} with documents · ${report.workspaces.empty} empty`}
              icon={<WorkspaceIcon className="h-5 w-5" />}
              tone="indigo"
            />
            <StatCard
              label="Chunks"
              value={formatNumber(report.chunks.total)}
              hint={
                report.chunks.total > 0
                  ? `${formatNumber(report.chunks.averageCharacters ?? 0)} characters per chunk on average`
                  : 'No saved chunks yet'
              }
              icon={<LayersIcon className="h-5 w-5" />}
              tone="violet"
            />
            <StatCard
              label="Embeddings"
              value={formatNumber(report.summary.validEmbeddings)}
              hint={
                report.chunks.total > 0
                  ? `${formatPercent(embeddings.coverageRate)} of chunks embedded · ${embeddings.documentsEmbedded} ${embeddings.documentsEmbedded === 1 ? 'document' : 'documents'} embedded`
                  : 'No saved chunks yet'
              }
              icon={<SearchIcon className="h-5 w-5" />}
              tone="emerald"
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="overflow-hidden">
              <CardHeader
                title="Documents by workspace"
                description="Documents saved in each workspace."
                icon={<WorkspaceIcon className="h-[18px] w-[18px]" />}
              />
              <div className="p-5 sm:p-6">
                {report.workspaces.rows.length === 0 ? (
                  <EmptyText>
                    No workspaces yet. Create a workspace and add documents to see counts here.
                  </EmptyText>
                ) : (
                  <BarList
                    ariaLabel="Documents by workspace"
                    items={report.workspaces.rows.map((row) => ({
                      key: row.workspaceId,
                      label: row.workspaceName,
                      value: row.documentCount,
                      display: `${formatNumber(row.documentCount)} ${row.documentCount === 1 ? 'document' : 'documents'}`,
                    }))}
                  />
                )}
              </div>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader
                title="Documents by file type"
                description="Added PDF, TXT and Markdown files."
                icon={<DocumentIcon className="h-[18px] w-[18px]" />}
              />
              <div className="space-y-4 p-5 sm:p-6">
                <BarList
                  ariaLabel="Documents by file type"
                  items={[
                    {
                      key: 'pdf',
                      label: 'PDF',
                      value: report.documents.byKind.pdf,
                      display: `${formatNumber(report.documents.byKind.pdf)}`,
                    },
                    {
                      key: 'txt',
                      label: 'TXT',
                      value: report.documents.byKind.txt,
                      display: `${formatNumber(report.documents.byKind.txt)}`,
                    },
                    {
                      key: 'md',
                      label: 'Markdown',
                      value: report.documents.byKind.md,
                      display: `${formatNumber(report.documents.byKind.md)}`,
                    },
                  ]}
                />
                <p className="border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">
                  {formatNumber(report.documents.totalPages)} saved{' '}
                  {report.documents.totalPages === 1 ? 'page' : 'pages'} ·{' '}
                  {formatNumber(report.documents.totalCharacters)} characters in saved chunks ·{' '}
                  {formatStorageSize(report.documents.totalFileSizeBytes)} added file size
                </p>
              </div>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="overflow-hidden">
              <CardHeader
                title="Processing outcomes"
                description="Success and failure from the document status saved for each file."
                icon={<DocumentIcon className="h-[18px] w-[18px]" />}
              />
              <div className="space-y-4 p-5 sm:p-6">
                <dl className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-emerald-200/70 bg-emerald-50/60 p-4">
                    <dt className="text-[13px] font-medium text-emerald-800">Success rate</dt>
                    <dd className="mt-1 text-2xl font-semibold tabular-nums text-emerald-900">
                      {formatPercent(processing.successRate)}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-red-200/70 bg-red-50/60 p-4">
                    <dt className="text-[13px] font-medium text-red-800">Failure rate</dt>
                    <dd className="mt-1 text-2xl font-semibold tabular-nums text-red-900">
                      {formatPercent(processing.failureRate)}
                    </dd>
                  </div>
                </dl>
                <BarList
                  ariaLabel="Document processing outcomes"
                  items={[
                    {
                      key: 'ready',
                      label: 'Ready',
                      value: processing.ready,
                      display: `${formatNumber(processing.ready)} ${processing.ready === 1 ? 'document' : 'documents'}`,
                    },
                    {
                      key: 'failed',
                      label: 'Failed',
                      value: processing.failed,
                      display: `${formatNumber(processing.failed)} ${processing.failed === 1 ? 'document' : 'documents'}`,
                    },
                    {
                      key: 'not-processed',
                      label: 'Not processed',
                      value: processing.notProcessed,
                      display: `${formatNumber(processing.notProcessed)} ${processing.notProcessed === 1 ? 'document' : 'documents'}`,
                    },
                  ]}
                />
                {processing.failureReasons.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                      Failure reasons
                    </h3>
                    <ul className="mt-2 space-y-1.5 text-[13px] leading-5 text-slate-600">
                      {processing.failureReasons.map((reason) => (
                        <li key={reason.message} className="flex justify-between gap-3">
                          <span className="min-w-0 break-words">{reason.message}</span>
                          <span className="shrink-0 font-semibold tabular-nums text-slate-700">
                            {reason.count}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="text-xs leading-5 text-slate-500">
                  Rates use {formatNumber(processing.ready + processing.failed)}{' '}
                  {processing.ready + processing.failed === 1 ? 'document' : 'documents'} with
                  a saved processing result. They show — when no document has a result yet.
                </p>
              </div>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader
                title="Embedding coverage"
                description="Chunks with a saved, valid embedding for each document."
                icon={<SearchIcon className="h-[18px] w-[18px]" />}
              />
              <div className="space-y-4 p-5 sm:p-6">
                <dl className="grid grid-cols-3 gap-3">
                  {[
                    ['Embedded', embeddings.documentsEmbedded],
                    ['Partial', embeddings.documentsPartial],
                    ['Not embedded', embeddings.documentsMissing],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-3.5"
                    >
                      <dt className="text-xs font-medium text-slate-500">{label}</dt>
                      <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900">
                        {formatNumber(Number(value))}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="text-[13px] leading-5 text-slate-600">
                  {formatNumber(embeddings.validEmbeddings)} of {formatNumber(embeddings.chunks)}{' '}
                  chunks have a valid embedding ({formatPercent(embeddings.coverageRate)}).{' '}
                  {embeddings.storedEmbeddings !== embeddings.validEmbeddings &&
                    `${formatNumber(embeddings.storedEmbeddings)} embedding ${
                      embeddings.storedEmbeddings === 1 ? 'record is' : 'records are'
                    } stored in total. `}
                  {embeddings.dimensions.length > 0 &&
                    `Vector size: ${embeddings.dimensions.join(', ')}. `}
                  {embeddings.models.length > 0 && `Model: ${embeddings.models.join(', ')}.`}
                </p>
                {coverageRows.length > 0 ? (
                  <BarList
                    ariaLabel="Embedding coverage by document"
                    maxValue={1}
                    items={coverageRows.map((row) => ({
                      key: row.documentId,
                      label: row.name,
                      value: row.embeddingCoverage ?? 0,
                      display: `${row.validEmbeddings}/${row.chunks} chunks · ${formatPercent(row.embeddingCoverage)}`,
                    }))}
                  />
                ) : (
                  <EmptyText>
                    No saved chunks yet. Process a document to see embedding coverage.
                  </EmptyText>
                )}
                {embeddings.documentsWithoutChunks > 0 && (
                  <p className="text-xs leading-5 text-slate-500">
                    {formatNumber(embeddings.documentsWithoutChunks)} ready{' '}
                    {embeddings.documentsWithoutChunks === 1 ? 'document has' : 'documents have'}{' '}
                    no saved chunks.
                  </p>
                )}
              </div>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="overflow-hidden">
              <CardHeader
                title="Storage usage"
                description="Measured size of saved data in this browser."
                icon={<DatabaseIcon className="h-[18px] w-[18px]" />}
              />
              <div className="space-y-4 p-5 sm:p-6">
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[13px] font-medium text-slate-600">Total stored</span>
                    <span className="text-xl font-semibold tabular-nums text-slate-900">
                      {formatStorageSize(storage.totalBytes)}
                    </span>
                  </div>
                  <div
                    className="mt-2.5 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100"
                    role="img"
                    aria-label={`Storage composition: ${storage.composition
                      .map((item) => `${item.label} ${formatPercent(item.share)}`)
                      .join(', ')}`}
                  >
                    {storage.composition.map((item, index) =>
                      item.bytes > 0 ? (
                        <div
                          key={item.key}
                          className={SEGMENT_COLORS[index]}
                          style={{ width: `${item.share * 100}%` }}
                          title={`${item.label}: ${formatStorageSize(item.bytes)} (${formatPercent(item.share)})`}
                        />
                      ) : null,
                    )}
                  </div>
                </div>
                <ul className="space-y-2 text-[13px]">
                  {storage.composition.map((item, index) => (
                    <li key={item.key} className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-2 text-slate-700">
                        <span
                          aria-hidden="true"
                          className={`h-2.5 w-2.5 rounded-sm ${SEGMENT_COLORS[index]}`}
                        />
                        {item.label}
                      </span>
                      <span className="tabular-nums text-slate-600">
                        {formatStorageSize(item.bytes)} · {formatPercent(item.share)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">
                  {storage.browserUsageBytes !== null && storage.browserQuotaBytes !== null
                    ? `Browser storage estimate: ${formatStorageSize(storage.browserUsageBytes)} used of ${formatStorageSize(storage.browserQuotaBytes)} (${formatStorageSize(storage.browserFreeBytes ?? 0)} free).`
                    : 'Browser storage estimate is not available in this browser.'}
                </p>
              </div>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader
                title="Indexing performance"
                description="Chunk measures and timings from real processing and embedding runs."
                icon={<AnalyticsIcon className="h-[18px] w-[18px]" />}
              />
              <div className="space-y-4 p-5 sm:p-6">
                <dl className="grid gap-3 sm:grid-cols-2">
                  {[
                    [
                      'Average chunk size',
                      report.chunks.averageCharacters !== null
                        ? `${formatNumber(report.chunks.averageCharacters)} characters`
                        : '—',
                    ],
                    [
                      'Smallest / largest chunk',
                      report.chunks.smallestCharacters !== null &&
                      report.chunks.largestCharacters !== null
                        ? `${formatNumber(report.chunks.smallestCharacters)} / ${formatNumber(report.chunks.largestCharacters)} characters`
                        : '—',
                    ],
                    [
                      'Average chunks per document',
                      formatDecimal(report.chunks.averageChunksPerDocument, 1),
                    ],
                    [
                      'Average processing time',
                      formatDuration(indexing.processingAverageMs),
                    ],
                    [
                      'Processing run success',
                      indexing.processingRuns > 0
                        ? `${formatPercent(indexing.processingSuccessRate)} of ${indexing.processingRuns} ${indexing.processingRuns === 1 ? 'run' : 'runs'}`
                        : 'No runs yet',
                    ],
                    [
                      'Average embedding time',
                      formatDuration(indexing.embeddingAverageMs),
                    ],
                    [
                      'Embedding run success',
                      indexing.embeddingRuns > 0
                        ? `${formatPercent(indexing.embeddingSuccessRate)} of ${indexing.embeddingRuns} ${indexing.embeddingRuns === 1 ? 'run' : 'runs'}`
                        : 'No runs yet',
                    ],
                    [
                      'Embedding speed',
                      indexing.embeddingChunksPerSecond !== null
                        ? `${formatDecimal(indexing.embeddingChunksPerSecond, 2)} chunks/s`
                        : '—',
                    ],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="rounded-xl border border-slate-200/70 bg-slate-50/70 px-4 py-3"
                    >
                      <dt className="text-xs font-medium text-slate-500">{label}</dt>
                      <dd className="mt-1 text-sm font-semibold tabular-nums text-slate-900">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                {indexing.recentRuns.length === 0 ? (
                  <EmptyText>
                    Timing data appears after you process documents or create embeddings.
                  </EmptyText>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full min-w-[440px] text-left text-xs">
                      <thead className="bg-slate-50 text-xs uppercase tracking-[0.1em] text-slate-500">
                        <tr className="border-b border-slate-200">
                          <th scope="col" className="px-3 py-2.5 font-semibold">
                            Recent run
                          </th>
                          <th scope="col" className="px-3 py-2.5 font-semibold">
                            When
                          </th>
                          <th scope="col" className="px-3 py-2.5 font-semibold">
                            Duration
                          </th>
                          <th scope="col" className="px-3 py-2.5 font-semibold">
                            Result
                          </th>
                          <th scope="col" className="px-3 py-2.5 font-semibold">
                            Chunks
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {indexing.recentRuns.slice(0, 6).map((run, index) => (
                          <tr key={`${run.at}-${run.type}-${index}`}>
                            <td className="px-3 py-2.5 font-medium text-slate-900">
                              {runTypeLabel(run.type)}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">
                              {formatDateTime(run.at)}
                            </td>
                            <td className="px-3 py-2.5 tabular-nums text-slate-600">
                              {formatDuration(run.durationMs)}
                            </td>
                            <td
                              className={`px-3 py-2.5 font-semibold ${
                                run.ok ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {run.ok ? 'Success' : 'Failed'}
                            </td>
                            <td className="px-3 py-2.5 tabular-nums text-slate-600">
                              {formatNumber(run.chunks)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <CardHeader
              title="Search activity"
              description="Searches from tracked local activity and saved search history."
              icon={<SearchIcon className="h-[18px] w-[18px]" />}
            />
            <div className="space-y-6 p-5 sm:p-6">
              {search.totalSearches === 0 ? (
                <EmptyText>
                  No search activity yet. Run a search to see activity and frequent topics
                  here.
                </EmptyText>
              ) : (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                    {[
                      ['Recorded searches', formatNumber(search.totalSearches)],
                      ['Last 7 days', formatNumber(search.last7Days)],
                      ['Average results', formatDecimal(search.averageResultCount, 1)],
                      ['Average search time', formatDuration(search.averageDurationMs)],
                      [
                        'Zero-result searches',
                        `${formatNumber(search.zeroResultCount)}${
                          search.zeroResultRate !== null
                            ? ` · ${formatPercent(search.zeroResultRate)}`
                            : ''
                        }`,
                      ],
                    ].map(([label, value]) => (
                      <div
                        key={label}
                        className="rounded-xl border border-slate-200/70 bg-slate-50/70 px-4 py-3.5"
                      >
                        <dt className="text-xs font-medium text-slate-500">{label}</dt>
                        <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <div className="grid gap-6 lg:grid-cols-2">
                    <div>
                      <h3 className="text-[13px] font-semibold text-slate-900">
                        Searches per day (last 14 days)
                      </h3>
                      <div className="mt-3">
                        <ColumnChart
                          ariaLabel="Searches per day, last 14 days"
                          items={search.activityByDay.map((day) => ({
                            key: day.date,
                            label: day.date.slice(8),
                            value: day.count,
                            title: `${day.date}: ${day.count} ${day.count === 1 ? 'search' : 'searches'}`,
                          }))}
                        />
                      </div>
                    </div>
                    <div>
                      <h3 className="text-[13px] font-semibold text-slate-900">
                        Frequently searched topics
                      </h3>
                      {search.topTopics.length === 0 ? (
                        <p className="mt-3 text-[13px] text-slate-500">
                          No query words to group yet. Searches with common words only are not
                          counted as topics.
                        </p>
                      ) : (
                        <div className="mt-3">
                          <BarList
                            ariaLabel="Frequently searched topics"
                            items={search.topTopics.map((topic) => ({
                              key: topic.term,
                              label: topic.term,
                              value: topic.count,
                              display: `${formatNumber(topic.count)} ${topic.count === 1 ? 'search' : 'searches'}`,
                            }))}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid gap-6 lg:grid-cols-2">
                    <div>
                      <h3 className="text-[13px] font-semibold text-slate-900">Top queries</h3>
                      {search.topQueries.length === 0 ? (
                        <p className="mt-3 text-[13px] text-slate-500">No queries yet.</p>
                      ) : (
                        <div className="mt-3">
                          <BarList
                            ariaLabel="Top search queries"
                            items={search.topQueries.map((query) => ({
                              key: query.query.toLowerCase(),
                              label: query.query,
                              value: query.count,
                              display: `${formatNumber(query.count)} ${query.count === 1 ? 'search' : 'searches'}`,
                            }))}
                          />
                        </div>
                      )}
                    </div>
                    <div>
                      <h3 className="text-[13px] font-semibold text-slate-900">
                        Recent searches
                      </h3>
                      <ul className="mt-3 divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
                        {search.recentSearches.slice(0, 6).map((entry, index) => (
                          <li
                            key={`${entry.at}-${index}`}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                          >
                            <span className="min-w-0 truncate font-medium text-slate-900">
                              {entry.query}
                            </span>
                            <span className="shrink-0 tabular-nums text-slate-500">
                              {formatNumber(entry.resultCount)}{' '}
                              {entry.resultCount === 1 ? 'result' : 'results'} ·{' '}
                              {formatDateTime(entry.at)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </>
              )}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
