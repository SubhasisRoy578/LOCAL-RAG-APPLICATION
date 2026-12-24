import type { BenchmarkMethodId, BenchmarkRun } from './run';

export interface QueryMetrics {
  precisionAtK: number;
  recallAtK: number;
  mrr: number;
  ndcgAtK: number;
}

/** Discounted gain for one relevance grade: grade 0, 1 or 2. */
function gain(grade: number): number {
  return grade > 0 ? 2 ** grade - 1 : 0;
}

/** Discounted cumulative gain of a ranked grade list. */
export function dcg(grades: number[]): number {
  let sum = 0;
  for (let i = 0; i < grades.length; i += 1) {
    sum += gain(grades[i]) / Math.log2(i + 2);
  }
  return sum;
}

/**
 * Metrics for one query.
 * rankedGrades: relevance grade of each returned chunk, best rank first.
 * relevantGrades: grade of every judged relevant chunk in the collection.
 * precisionAtK divides by K. recallAtK divides by the number of relevant chunks.
 * MRR uses the whole returned list. nDCG@K uses gains 2^grade - 1.
 */
export function computeQueryMetrics(
  rankedGrades: number[],
  relevantGrades: number[],
  k: number,
): QueryMetrics {
  const cutoff = Math.max(1, Math.trunc(k));
  const top = rankedGrades.slice(0, cutoff);
  const relevantInTop = top.filter((grade) => grade > 0).length;
  const totalRelevant = relevantGrades.length;

  const precisionAtK = relevantInTop / cutoff;
  const recallAtK = totalRelevant > 0 ? relevantInTop / totalRelevant : 0;

  const firstRelevant = rankedGrades.findIndex((grade) => grade > 0);
  const mrr = firstRelevant >= 0 ? 1 / (firstRelevant + 1) : 0;

  const idealGrades = [...relevantGrades].sort((a, b) => b - a);
  const ideal = dcg(idealGrades.slice(0, cutoff));
  const ndcgAtK = ideal > 0 ? dcg(top) / ideal : 0;

  return { precisionAtK, recallAtK, mrr, ndcgAtK };
}

export interface MethodSummary {
  metrics: QueryMetrics;
  averageLatencyMs: number;
}

export interface EvaluatedQuery {
  id: string;
  query: string;
  category: string;
  relevantChunks: { documentName: string; chunkIndex: number; grade: number }[];
  methods: Record<
    BenchmarkMethodId,
    {
      metrics: QueryMetrics;
      latencyMs: number;
      ranked: BenchmarkRun['queries'][number]['methods'][BenchmarkMethodId]['ranked'];
    }
  >;
}

export interface RunEvaluation {
  k: number;
  queryCount: number;
  methods: Record<BenchmarkMethodId, MethodSummary>;
  queries: EvaluatedQuery[];
}

export const BENCHMARK_METHODS: BenchmarkMethodId[] = ['bm25', 'semantic', 'hybrid'];

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Compute per-query metrics and averages for one K value. */
export function evaluateRun(run: BenchmarkRun, k: number): RunEvaluation {
  const queries: EvaluatedQuery[] = run.queries.map((item) => {
    const methods = {} as EvaluatedQuery['methods'];
    for (const method of BENCHMARK_METHODS) {
      const result = item.methods[method];
      const rankedGrades = result.ranked.map((entry) => entry.grade);
      methods[method] = {
        metrics: computeQueryMetrics(rankedGrades, item.relevantGrades, k),
        latencyMs: result.durationMs,
        ranked: result.ranked,
      };
    }
    return {
      id: item.id,
      query: item.query,
      category: item.category,
      relevantChunks: item.relevantChunks,
      methods,
    };
  });

  const summaries = {} as Record<BenchmarkMethodId, MethodSummary>;
  for (const method of BENCHMARK_METHODS) {
    const items = queries.map((item) => item.methods[method]);
    summaries[method] = {
      metrics: {
        precisionAtK: average(items.map((entry) => entry.metrics.precisionAtK)),
        recallAtK: average(items.map((entry) => entry.metrics.recallAtK)),
        mrr: average(items.map((entry) => entry.metrics.mrr)),
        ndcgAtK: average(items.map((entry) => entry.metrics.ndcgAtK)),
      },
      averageLatencyMs: average(items.map((entry) => entry.latencyMs)),
    };
  }

  return { k, queryCount: queries.length, methods: summaries, queries };
}
