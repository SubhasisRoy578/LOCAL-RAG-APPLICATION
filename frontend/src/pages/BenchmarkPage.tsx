import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Field, Select } from '@/components/ui/FormControls';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { BenchmarkIcon, DownloadIcon, InfoIcon } from '@/components/icons';
import { ProcessingStatus } from '@/components/documents/ProcessingStatus';
import { useApp } from '@/context/AppContext';
import { downloadTextFile } from '@/lib/download';
import { formatDate } from '@/lib/files';
import { EmbeddingCancelledError, EmbeddingError } from '@/lib/embeddings';
import { SearchError } from '@/lib/search';
import { BENCHMARK_DOCUMENTS, BENCHMARK_QUERIES } from '@/lib/benchmark/dataset';
import { BENCHMARK_METHODS, evaluateRun, type EvaluatedQuery } from '@/lib/benchmark/metrics';
import {
  benchmarkFileName,
  buildBenchmarkCsv,
  buildBenchmarkJson,
  METHOD_LABEL,
} from '@/lib/benchmark/export';
import { runBenchmark, type BenchmarkMethodId, type BenchmarkRun } from '@/lib/benchmark/run';

const K_OPTIONS = [3, 5, 10];
const CATEGORY_LABEL: Record<string, string> = {
  keyword: 'Exact keywords',
  paraphrase: 'Paraphrase',
  mixed: 'Mixed',
};
const CATEGORY_TONE: Record<string, 'amber' | 'indigo' | 'green'> = {
  keyword: 'amber',
  paraphrase: 'indigo',
  mixed: 'green',
};

interface Feedback {
  tone: 'error' | 'warning';
  text: string;
}

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}

function formatMetric(value: number): string {
  return value.toFixed(3);
}

function bestMethods(
  methods: Record<BenchmarkMethodId, { metrics: { precisionAtK: number; recallAtK: number; mrr: number; ndcgAtK: number } }>,
  key: 'precisionAtK' | 'recallAtK' | 'mrr' | 'ndcgAtK',
): Set<BenchmarkMethodId> {
  let best = -Infinity;
  for (const method of BENCHMARK_METHODS) {
    best = Math.max(best, methods[method].metrics[key]);
  }
  const winners = new Set<BenchmarkMethodId>();
  for (const method of BENCHMARK_METHODS) {
    if (Math.abs(methods[method].metrics[key] - best) < 1e-12) winners.add(method);
  }
  return winners;
}

export function BenchmarkPage() {
  const { workspaces, documents } = useApp();
  const [k, setK] = useState(5);
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [stage, setStage] = useState('');
  const [percent, setPercent] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [run, setRun] = useState<BenchmarkRun | null>(null);
  const jobRef = useRef<AbortController | null>(null);

  // Stop a benchmark when the page closes.
  useEffect(() => {
    return () => {
      jobRef.current?.abort();
      jobRef.current = null;
    };
  }, []);

  const evaluation = useMemo(() => (run ? evaluateRun(run, k) : null), [run, k]);

  const savedCount = workspaces.length + documents.length;

  const handleRun = async () => {
    if (running) return;
    const controller = new AbortController();
    jobRef.current = controller;
    setRunning(true);
    setCancelling(false);
    setFeedback(null);
    setStage('Preparing the test collection');
    setPercent(1);

    try {
      const result = await runBenchmark({
        signal: controller.signal,
        onProgress: (progress) => {
          if (controller.signal.aborted) return;
          setStage(progress.stage);
          setPercent((prev) => Math.min(99, Math.max(prev, Math.round(progress.percent))));
        },
      });
      if (jobRef.current !== controller) return;
      if (!controller.signal.aborted) {
        setPercent(100);
        setRun(result);
      }
    } catch (error) {
      if (jobRef.current !== controller) return;
      if (controller.signal.aborted || error instanceof EmbeddingCancelledError) {
        setFeedback({ tone: 'warning', text: 'The benchmark was cancelled.' });
      } else if (error instanceof EmbeddingError || error instanceof SearchError) {
        setFeedback({ tone: 'error', text: error.message });
      } else {
        setFeedback({ tone: 'error', text: 'The benchmark failed. Try again.' });
      }
    } finally {
      if (jobRef.current === controller) {
        jobRef.current = null;
        setRunning(false);
        setCancelling(false);
      }
    }
  };

  const handleCancel = () => {
    const controller = jobRef.current;
    if (!controller) return;
    setCancelling(true);
    setStage('Cancelling…');
    controller.abort();
  };

  const handleExport = (format: 'csv' | 'json') => {
    if (!run) return;
    try {
      const filename = benchmarkFileName(run, k, format);
      if (format === 'csv') {
        downloadTextFile(filename, buildBenchmarkCsv(run, k), 'text/csv');
      } else {
        downloadTextFile(filename, buildBenchmarkJson(run, k), 'application/json');
      }
    } catch {
      setFeedback({ tone: 'error', text: 'The results could not be exported. Try again.' });
    }
  };

  const best = evaluation
    ? {
        precisionAtK: bestMethods(evaluation.methods, 'precisionAtK'),
        recallAtK: bestMethods(evaluation.methods, 'recallAtK'),
        mrr: bestMethods(evaluation.methods, 'mrr'),
        ndcgAtK: bestMethods(evaluation.methods, 'ndcgAtK'),
      }
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Benchmark"
        description="Measure search quality on a built-in test collection."
      />

      <div className="ui-info-panel flex items-start gap-3.5 p-4 sm:p-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
          <InfoIcon className="h-[18px] w-[18px]" />
        </div>
        <div className="space-y-2 text-[13px] leading-6 text-slate-600 sm:text-sm">
          <p>
            The test collection has {BENCHMARK_DOCUMENTS.length} short documents and{' '}
            {BENCHMARK_QUERIES.length} questions (exact keyword, paraphrase and mixed). The
            documents are processed in memory with the real text extractor, chunker and embedding
            model. Each question runs through BM25 keyword search, semantic search and hybrid
            search. Nothing is sent to a server, and your saved workspaces and documents are not
            read or changed.
          </p>
          <p className="text-xs leading-5 text-slate-500">
            Metrics: Precision@K = relevant chunks in the top K divided by K. Recall@K = relevant
            chunks in the top K divided by all judged relevant chunks. MRR = 1 / rank of the first
            relevant chunk. nDCG@K uses graded relevance (grade 2 = direct answer, grade 1 =
            related). A chunk is judged relevant when it contains the expected answer text.
          </p>
        </div>
      </div>

      <Card className="p-5 sm:p-6">
        <div className="flex flex-wrap items-end gap-4">
          <Field label="K (top results)" htmlFor="benchmark-k">
            <Select
              id="benchmark-k"
              value={String(k)}
              disabled={running}
              onChange={(event) => setK(Number(event.target.value))}
              className="w-36"
            >
              {K_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  Top {value} results
                </option>
              ))}
            </Select>
          </Field>
          <Button type="button" onClick={() => void handleRun()} disabled={running}>
            <BenchmarkIcon className="h-4 w-4" />
            {running ? 'Running benchmark…' : run ? 'Run benchmark again' : 'Run benchmark'}
          </Button>
          {run && !running && (
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleExport('csv')}
                disabled={!run}
              >
                <DownloadIcon className="h-4 w-4" />
                Export CSV
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleExport('json')}
                disabled={!run}
              >
                <DownloadIcon className="h-4 w-4" />
                Export JSON
              </Button>
            </div>
          )}
        </div>

        {running && (
          <div className="mt-4">
            <ProcessingStatus
              title="Running the search benchmark"
              stage={stage}
              percent={percent}
              cancelling={cancelling}
              onCancel={handleCancel}
            />
          </div>
        )}
      </Card>

      {feedback && (
        <Notice tone={feedback.tone === 'error' ? 'error' : 'warning'}>
          {feedback.text}
        </Notice>
      )}

      {savedCount > 0 && !running && !run && (
        <p className="text-xs text-slate-500">
          Your saved data ({workspaces.length} {workspaces.length === 1 ? 'workspace' : 'workspaces'},{' '}
          {documents.length} {documents.length === 1 ? 'document' : 'documents'}) is not used by
          this benchmark.
        </p>
      )}

      {!running && !run && !feedback && (
        <Card className="p-5 sm:p-6">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50 to-sky-50 text-indigo-700">
              <BenchmarkIcon className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                What you will see
              </p>
              <p className="mt-1.5 max-w-3xl text-sm leading-6 text-slate-600">
                Select Run benchmark. LocalRAG creates embeddings for the test documents with
                the local model, runs every question with BM25, semantic and hybrid search,
                and shows Precision@K, Recall@K, MRR and nDCG@K for each method, plus the
                ranked chunks for every question. The first run loads the embedding model and
                takes longer.
              </p>
            </div>
          </div>
        </Card>
      )}

      {!running && run && evaluation && (
        <>
          <Card className="p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                  Benchmark run
                </h2>
                <p className="mt-1.5 text-sm leading-6 text-slate-600">
                  {run.dataset.documentCount} documents · {run.dataset.chunkCount} chunks ·{' '}
                  {run.dataset.queryCount} questions ({run.dataset.categoryCounts.keyword}{' '}
                  exact keywords, {run.dataset.categoryCounts.paraphrase} paraphrases,{' '}
                  {run.dataset.categoryCounts.mixed} mixed)
                </p>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  Started {formatDate(run.startedAt)} · embedding {run.embedding.model} on{' '}
                  {run.embedding.backend} · document embeddings {formatMs(run.embedMs)} · total
                  run {formatMs(run.totalMs)}
                </p>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  Ranking settings: RRF k = {run.config.rrfK}, meaning weight ={' '}
                  {run.config.semanticWeight}, keyword weight = {run.config.keywordWeight}, minimum
                  cosine similarity = {run.config.minSimilarity}, keyword ratio cutoff ={' '}
                  {run.config.keywordMinRatio}, result limit = {run.config.limit}.
                </p>
              </div>
              <Badge tone="green">Measured on this device</Badge>
            </div>
            {run.issues.length > 0 && (
              <Notice tone="warning" className="mt-4">
                <p className="font-semibold">Test collection warnings</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-xs leading-5">
                  {run.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </Notice>
            )}
          </Card>

          <Card className="overflow-hidden">
            <div className="border-b border-slate-200/80 px-5 py-4 sm:px-6">
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                Overall results (K = {evaluation.k})
              </h2>
              <p className="mt-1 max-w-3xl text-[13px] leading-5 text-slate-500">
                Average over {evaluation.queryCount} questions. The best value in each metric
                column is bold. Query time includes the local query embedding.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[660px] text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-[0.1em] text-slate-500">
                  <tr className="border-b border-slate-200">
                    <th className="px-5 py-3 font-semibold sm:px-6">Method</th>
                    <th className="px-3 py-3 font-semibold">Precision@{evaluation.k}</th>
                    <th className="px-3 py-3 font-semibold">Recall@{evaluation.k}</th>
                    <th className="px-3 py-3 font-semibold">MRR</th>
                    <th className="px-3 py-3 font-semibold">nDCG@{evaluation.k}</th>
                    <th className="px-5 py-3 font-semibold sm:px-6">Avg query time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {BENCHMARK_METHODS.map((method) => {
                    const summary = evaluation.methods[method];
                    return (
                      <tr key={method} className="transition-colors hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 font-semibold text-slate-900 sm:px-6">
                          {METHOD_LABEL[method]}
                        </td>
                        <td className="px-3 py-3.5 tabular-nums text-slate-700">
                          <span
                            className={best?.precisionAtK.has(method) ? 'font-semibold text-indigo-700' : ''}
                          >
                            {formatMetric(summary.metrics.precisionAtK)}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 tabular-nums text-slate-700">
                          <span
                            className={best?.recallAtK.has(method) ? 'font-semibold text-indigo-700' : ''}
                          >
                            {formatMetric(summary.metrics.recallAtK)}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 tabular-nums text-slate-700">
                          <span className={best?.mrr.has(method) ? 'font-semibold text-indigo-700' : ''}>
                            {formatMetric(summary.metrics.mrr)}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 tabular-nums text-slate-700">
                          <span
                            className={best?.ndcgAtK.has(method) ? 'font-semibold text-indigo-700' : ''}
                          >
                            {formatMetric(summary.metrics.ndcgAtK)}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 tabular-nums text-slate-700 sm:px-6">
                          {formatMs(summary.averageLatencyMs)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Results for each question</h2>
            {evaluation.queries.map((item, index) => (
              <QueryResultCard key={item.id} item={item} index={index} k={evaluation.k} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function QueryResultCard({
  item,
  index,
  k,
}: {
  item: EvaluatedQuery;
  index: number;
  k: number;
}) {
  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50 text-xs font-bold text-indigo-700">
          {index + 1}
        </span>
        <p className="text-sm font-semibold text-slate-900">{item.query}</p>
        <Badge tone={CATEGORY_TONE[item.category] ?? 'slate'}>
          {CATEGORY_LABEL[item.category] ?? item.category}
        </Badge>
      </div>
      <p className="mt-1.5 text-xs leading-5 text-slate-500">
        Relevant chunks:{' '}
        {item.relevantChunks
          .map((chunk) => `${chunk.documentName} (grade ${chunk.grade})`)
          .join(', ')}
      </p>

      <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[680px] text-left text-xs">
          <thead className="bg-slate-50 text-xs uppercase tracking-[0.1em] text-slate-500">
            <tr className="border-b border-slate-200">
              <th className="px-3 py-2.5 font-semibold">Method</th>
              <th className="px-3 py-2.5 font-semibold">Top results (rank. document, grade)</th>
              <th className="px-3 py-2.5 font-semibold">P@{k}</th>
              <th className="px-3 py-2.5 font-semibold">R@{k}</th>
              <th className="px-3 py-2.5 font-semibold">RR</th>
              <th className="px-3 py-2.5 font-semibold">nDCG@{k}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {BENCHMARK_METHODS.map((method) => {
              const result = item.methods[method];
              const top = result.ranked.slice(0, 3);
              return (
                <tr key={method} className="transition-colors hover:bg-slate-50/70">
                  <td className="whitespace-nowrap px-3 py-2.5 font-semibold text-slate-900">
                    {METHOD_LABEL[method]}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">
                    {top.length === 0 ? (
                      <span className="text-slate-500">No results</span>
                    ) : (
                      <ul className="flex flex-wrap gap-x-3 gap-y-1">
                        {top.map((entry) => (
                          <li
                            key={entry.chunkId}
                            className={`whitespace-nowrap ${
                              entry.grade > 0
                                ? 'font-medium text-emerald-700'
                                : 'text-slate-500'
                            }`}
                          >
                            {entry.rank}. {entry.documentName}
                            {entry.grade > 0 ? ` (grade ${entry.grade})` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-slate-700">
                    {result.metrics.precisionAtK.toFixed(2)}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-slate-700">
                    {result.metrics.recallAtK.toFixed(2)}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-slate-700">
                    {result.metrics.mrr.toFixed(2)}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums text-slate-700">
                    {result.metrics.ndcgAtK.toFixed(2)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
