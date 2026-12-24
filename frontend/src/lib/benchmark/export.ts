import { BENCHMARK_METHODS, evaluateRun, type EvaluatedQuery, type QueryMetrics } from './metrics';
import type { BenchmarkMethodId, BenchmarkRun } from './run';

export const METHOD_LABEL: Record<BenchmarkMethodId, string> = {
  bm25: 'BM25 keywords',
  semantic: 'Semantic',
  hybrid: 'Hybrid (RRF)',
};

function csvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(cells: (string | number)[]): string {
  return cells.map(csvCell).join(',');
}

function describeRanked(entry: EvaluatedQuery['methods'][BenchmarkMethodId]['ranked'][number]) {
  return `${entry.documentName}#${entry.chunkIndex + 1}[grade ${entry.grade}, score ${entry.score.toFixed(4)}, ${entry.mode}]`;
}

/**
 * Build a CSV with one summary row per method and one row per query and method.
 * All numbers come from the measured run.
 */
export function buildBenchmarkCsv(run: BenchmarkRun, k: number): string {
  const evaluation = evaluateRun(run, k);
  const header = [
    'row_type',
    'method',
    'query_id',
    'query',
    'category',
    'k',
    'precision_at_k',
    'recall_at_k',
    'mrr',
    'ndcg_at_k',
    'latency_ms',
    'relevant_count',
    'retrieved_count',
    'top_results',
    'run_started_at',
    'embedding_model',
    'embedding_backend',
  ];
  const lines: string[] = [csvRow(header)];
  const meta = [run.startedAt, run.embedding.model, run.embedding.backend] as const;

  for (const method of BENCHMARK_METHODS) {
    const summary = evaluation.methods[method];
    lines.push(
      csvRow([
        'summary',
        METHOD_LABEL[method],
        '',
        'All queries (average)',
        '',
        k,
        summary.metrics.precisionAtK.toFixed(4),
        summary.metrics.recallAtK.toFixed(4),
        summary.metrics.mrr.toFixed(4),
        summary.metrics.ndcgAtK.toFixed(4),
        summary.averageLatencyMs.toFixed(2),
        '',
        '',
        '',
        ...meta,
      ]),
    );
  }

  for (const item of evaluation.queries) {
    for (const method of BENCHMARK_METHODS) {
      const result = item.methods[method];
      lines.push(
        csvRow([
          'query',
          METHOD_LABEL[method],
          item.id,
          item.query,
          item.category,
          k,
          result.metrics.precisionAtK.toFixed(4),
          result.metrics.recallAtK.toFixed(4),
          result.metrics.mrr.toFixed(4),
          result.metrics.ndcgAtK.toFixed(4),
          result.latencyMs.toFixed(2),
          item.relevantChunks.length,
          result.ranked.length,
          result.ranked.slice(0, 5).map(describeRanked).join('; '),
          ...meta,
        ]),
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

interface JsonQueryMethod {
  metrics: QueryMetrics;
  latencyMs: number;
  ranked: EvaluatedQuery['methods'][BenchmarkMethodId]['ranked'];
}

/** Build a JSON export with averages, config and every ranked result. */
export function buildBenchmarkJson(run: BenchmarkRun, k: number): string {
  const evaluation = evaluateRun(run, k);
  const aggregates: Record<string, unknown> = {};
  for (const method of BENCHMARK_METHODS) {
    const summary = evaluation.methods[method];
    aggregates[method] = {
      label: METHOD_LABEL[method],
      precisionAtK: summary.metrics.precisionAtK,
      recallAtK: summary.metrics.recallAtK,
      mrr: summary.metrics.mrr,
      ndcgAtK: summary.metrics.ndcgAtK,
      averageLatencyMs: summary.averageLatencyMs,
    };
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    k,
    dataset: run.dataset,
    config: run.config,
    embedding: run.embedding,
    timing: { totalMs: run.totalMs, embedMs: run.embedMs },
    startedAt: run.startedAt,
    issues: run.issues,
    aggregates,
    queries: evaluation.queries.map((item) => {
      const methods: Record<string, JsonQueryMethod> = {};
      for (const method of BENCHMARK_METHODS) {
        methods[method] = item.methods[method];
      }
      return {
        id: item.id,
        query: item.query,
        category: item.category,
        relevantChunks: item.relevantChunks,
        methods,
      };
    }),
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Prepare the file name for an export. */
export function benchmarkFileName(run: BenchmarkRun, k: number, extension: 'csv' | 'json'): string {
  const stamp = run.startedAt.replace(/[:.]/g, '-');
  return `localrag-benchmark-${stamp}-k${k}.${extension}`;
}
