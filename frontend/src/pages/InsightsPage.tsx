import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonStyles } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Select } from '@/components/ui/FormControls';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { ProcessingStatus } from '@/components/documents/ProcessingStatus';
import {
  BookmarkIcon,
  InsightsIcon,
  ScaleIcon,
} from '@/components/icons';
import { CitationDialog } from '@/components/insights/CitationDialog';
import { useApp } from '@/context/AppContext';
import { getChunkEmbeddings, getDocumentContent } from '@/lib/db';
import {
  AnswerCancelledError,
  truncateExact,
} from '@/lib/answer';
import { ANSWER_MODEL_ID, ANSWER_MODEL_NAME } from '@/lib/answerConfig';
import { localAnswerClient, localAnswerGenerator } from '@/lib/answerModel';
import { isModelDownloaded } from '@/lib/modelStatus';
import {
  compareDocuments,
  extractDocumentInsights,
  summarizeDocument,
  type ComparisonMatch,
  type ComparisonValueDifference,
  type DocumentComparison,
  type DocumentInsights,
  type DocumentSummary,
  type InsightCitation,
  type KeyFact,
  type SharedTopic,
  type TopicItem,
} from '@/lib/insights';
import {
  addFinding,
  loadFindings,
  saveFindings,
  type FindingKind,
  type NewFinding,
} from '@/lib/findings';
import type { TextChunk } from '@/types';

interface Feedback {
  tone: 'success' | 'warning' | 'error' | 'info';
  text: string;
}

function CitationButton({
  citation,
  onOpen,
  label,
}: {
  citation: InsightCitation;
  onOpen: (citation: InsightCitation) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(citation)}
      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-left text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 focus-visible:ring-2 focus-visible:ring-indigo-500/40"
    >
      <span className="sr-only">
        Open citation: {citation.documentName}, page {citation.page}, chunk{' '}
        {citation.chunkIndex + 1}.{' '}
      </span>
      <span className="truncate">
        {label ? `${label} · ` : ''}
        {citation.documentName} · page {citation.page}
      </span>
    </button>
  );
}

function QuoteBox({
  citation,
  onOpen,
}: {
  citation: InsightCitation;
  onOpen: (citation: InsightCitation) => void;
}) {
  return (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5">
      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
        “{citation.quote}”
      </p>
      <div className="mt-2">
        <CitationButton citation={citation} onOpen={onOpen} />
      </div>
    </div>
  );
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function uniqueCitations(citations: InsightCitation[]): InsightCitation[] {
  const seen = new Set<string>();
  const list: InsightCitation[] = [];
  for (const citation of citations) {
    const key = `${citation.chunkId}:${citation.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(citation);
  }
  return list;
}

const EMPTY_SUMMARY = 'No saved text was found for this document.';

export function InsightsPage() {
  const { documents } = useApp();

  const [selectedDocId, setSelectedDocId] = useState('');
  const [chunks, setChunks] = useState<TextChunk[]>([]);
  const [insights, setInsights] = useState<DocumentInsights | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const [summaryOverride, setSummaryOverride] = useState<DocumentSummary | null>(null);
  const [summaryNote, setSummaryNote] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryCancelling, setSummaryCancelling] = useState(false);
  const [summaryStage, setSummaryStage] = useState('');
  const [summaryPercent, setSummaryPercent] = useState(0);
  const summaryJobRef = useRef<AbortController | null>(null);

  const [compareA, setCompareA] = useState('');
  const [compareB, setCompareB] = useState('');
  const [comparison, setComparison] = useState<DocumentComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const [citation, setCitation] = useState<InsightCitation | null>(null);

  const selectedDocument = useMemo(
    () => documents.find((doc) => doc.id === selectedDocId) ?? documents[0] ?? null,
    [documents, selectedDocId],
  );
  const activeDocId = selectedDocument?.id ?? '';

  useEffect(() => {
    if (documents.length > 0 && !documents.some((doc) => doc.id === selectedDocId)) {
      setSelectedDocId(documents[0].id);
    }
    if (documents.length === 0 && selectedDocId) setSelectedDocId('');
  }, [documents, selectedDocId]);

  const activeCompareA = useMemo(() => {
    if (documents.some((doc) => doc.id === compareA)) return compareA;
    return documents[0]?.id ?? '';
  }, [documents, compareA]);
  const activeCompareB = useMemo(() => {
    if (compareB && compareB !== activeCompareA && documents.some((doc) => doc.id === compareB)) {
      return compareB;
    }
    return documents.find((doc) => doc.id !== activeCompareA)?.id ?? '';
  }, [documents, compareA, compareB, activeCompareA]);

  // Cancel local summary work when the document changes or the page closes.
  useEffect(() => {
    const controller = summaryJobRef.current;
    if (controller) {
      summaryJobRef.current = null;
      controller.abort();
      localAnswerClient.cancel();
    }
    setSummaryLoading(false);
    setSummaryCancelling(false);
    setSummaryStage('');
    setSummaryOverride(null);
    setSummaryNote(null);
  }, [activeDocId]);

  useEffect(() => {
    return () => {
      const controller = summaryJobRef.current;
      summaryJobRef.current = null;
      controller?.abort();
      localAnswerClient.dispose();
    };
  }, []);

  // Read the saved text and build extractive insights for the chosen document.
  useEffect(() => {
    if (!selectedDocument) {
      setChunks([]);
      setInsights(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setInsights(null);
    setChunks([]);
    getDocumentContent(selectedDocument.id)
      .then((content) => {
        if (!active) return;
        setChunks(content.chunks);
        if (content.chunks.length === 0) {
          setLoadError(
            'This document has no saved text yet. Process it on the Documents page first.',
          );
          return;
        }
        setInsights(extractDocumentInsights(selectedDocument, content.chunks));
      })
      .catch(() => {
        if (!active) return;
        setLoadError('The saved text could not be read from this browser.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedDocument]);

  useEffect(() => {
    setComparison(null);
    setCompareError(null);
  }, [activeCompareA, activeCompareB]);

  const handleSave = (kind: FindingKind, title: string, text: string, citations: InsightCitation[]) => {
    if (citations.length === 0) {
      setFeedback({
        tone: 'warning',
        text: 'This finding has no citation, so LocalRAG cannot save it. Every saved finding needs a source quote.',
      });
      return;
    }
    let current = [...loadFindings()];
    const result = addFinding(current, { kind, title, text, citations } satisfies NewFinding);
    if (result.duplicate) {
      setFeedback({ tone: 'info', text: 'This finding is already saved.' });
      return;
    }
    current = result.entries;
    const saved = saveFindings(current);
    setFeedback(
      saved
        ? { tone: 'success', text: `Saved “${title}” to Saved findings.` }
        : {
            tone: 'warning',
            text: 'The finding could not be stored in this browser. Storage may be full or blocked.',
          },
    );
  };

  const stopSummaryJob = () => {
    const controller = summaryJobRef.current;
    if (!controller) return;
    summaryJobRef.current = null;
    setSummaryCancelling(true);
    setSummaryStage('Cancelling…');
    controller.abort();
    localAnswerClient.cancel();
    setSummaryLoading(false);
    setSummaryCancelling(false);
    setSummaryStage('');
    setSummaryNote('Summary generation was cancelled. The quoted summary is shown.');
  };

  const handleLocalSummary = async () => {
    if (!selectedDocument || !insights || chunks.length === 0 || summaryLoading) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const downloaded = await isModelDownloaded(ANSWER_MODEL_ID, ANSWER_MODEL_NAME);
      if (!downloaded) {
        setSummaryNote(
          'You are offline and the local answer model is not saved in this browser. Connect to the internet and download the model in Settings to write summaries offline. The quoted summary stays available.',
        );
        return;
      }
    }
    const controller = new AbortController();
    summaryJobRef.current = controller;
    setSummaryOverride(null);
    setSummaryNote(null);
    setSummaryLoading(true);
    setSummaryCancelling(false);
    setSummaryStage('Preparing document sources');
    setSummaryPercent(5);
    try {
      const result = await summarizeDocument(selectedDocument, chunks, {
        useLocalModel: true,
        generator: localAnswerGenerator,
        signal: controller.signal,
        onProgress: (progress) => {
          if (controller.signal.aborted) return;
          setSummaryStage(progress.stage);
          setSummaryPercent((prev) => Math.max(prev, progress.percent));
        },
      });
      if (summaryJobRef.current !== controller) return;
      setSummaryPercent(100);
      setSummaryOverride(result);
    } catch (error) {
      if (summaryJobRef.current !== controller) return;
      if (error instanceof AnswerCancelledError) {
        setSummaryNote('Summary generation was cancelled. The quoted summary is shown.');
      } else {
        setSummaryNote('The local model could not create a summary. The quoted summary is shown.');
      }
    } finally {
      if (summaryJobRef.current === controller) {
        summaryJobRef.current = null;
        setSummaryLoading(false);
        setSummaryCancelling(false);
      }
    }
  };

  const handleCompare = async () => {
    if (comparing) return;
    const docA = documents.find((doc) => doc.id === activeCompareA);
    const docB = documents.find((doc) => doc.id === activeCompareB);
    if (!docA || !docB || docA.id === docB.id) {
      setCompareError('Choose two different documents to compare.');
      setComparison(null);
      return;
    }
    setComparing(true);
    setCompareError(null);
    setComparison(null);
    try {
      const [contentA, contentB, embeddingsA, embeddingsB] = await Promise.all([
        getDocumentContent(docA.id),
        getDocumentContent(docB.id),
        getChunkEmbeddings(docA.id).catch(() => []),
        getChunkEmbeddings(docB.id).catch(() => []),
      ]);
      if (contentA.chunks.length === 0 || contentB.chunks.length === 0) {
        setCompareError(
          'One or both documents have no saved text yet. Process them on the Documents page first.',
        );
        return;
      }
      setComparison(
        compareDocuments(docA, contentA.chunks, docB, contentB.chunks, {
          embeddingsA,
          embeddingsB,
        }),
      );
    } catch {
      setCompareError('The saved documents could not be read from this browser.');
    } finally {
      setComparing(false);
    }
  };

  const handleSaveComparison = () => {
    if (!comparison) return;
    const lines: string[] = [];
    const citations: InsightCitation[] = [];
    const add = (item: InsightCitation) => {
      citations.push(item);
    };
    lines.push(
      `Text similarity: ${formatPercent(comparison.lexicalSimilarity)}.${
        comparison.embeddingSimilarity !== null
          ? ` Best passage meaning similarity: ${formatPercent(comparison.embeddingSimilarity)}.`
          : ' Saved embeddings were not available, so this comparison used text only.'
      }`,
    );
    lines.push(`Similar sentences: ${comparison.sentenceCountA} in ${comparison.documentA.name}, ${comparison.sentenceCountB} in ${comparison.documentB.name}.`);
    if (comparison.sharedTopics.length > 0) {
      lines.push(
        `Shared topics: ${comparison.sharedTopics.map((topic) => topic.term).join(', ')}.`,
      );
      for (const topic of comparison.sharedTopics.slice(0, 3)) {
        add(topic.left.citation);
        add(topic.right.citation);
      }
    }
    if (comparison.valueDifferences.length > 0) {
      for (const diff of comparison.valueDifferences) {
        lines.push(
          `Different values: “${diff.left.quote}” (${comparison.documentA.name}) compared with “${diff.right.quote}” (${comparison.documentB.name}).`,
        );
        add(diff.left);
        add(diff.right);
      }
    }
    if (comparison.similarities.length > 0) {
      for (const match of comparison.similarities.slice(0, 2)) {
        lines.push(
          `Similar passages (${formatPercent(match.textScore)} word overlap): “${match.left.quote}” and “${match.right.quote}”.`,
        );
        add(match.left);
        add(match.right);
      }
    }
    if (comparison.onlyInAKeyPoints.length > 0) {
      lines.push(
        `Only in ${comparison.documentA.name}: ${comparison.onlyInAKeyPoints
          .map((item) => `“${item.text}”`)
          .join(' ')}`,
      );
      for (const item of comparison.onlyInAKeyPoints) add(item.citation);
    }
    if (comparison.onlyInBKeyPoints.length > 0) {
      lines.push(
        `Only in ${comparison.documentB.name}: ${comparison.onlyInBKeyPoints
          .map((item) => `“${item.text}”`)
          .join(' ')}`,
      );
      for (const item of comparison.onlyInBKeyPoints) add(item.citation);
    }
    const title = `${comparison.documentA.name} vs ${comparison.documentB.name}`;
    handleSave(
      'comparison',
      truncateExact(title, 180),
      lines.join('\n'),
      uniqueCitations(citations),
    );
  };

  const summary = summaryOverride ?? insights?.summary ?? null;
  const isLocalSummary = summary?.method === 'local-model';

  if (documents.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Insights"
          description="Summaries, topics, key information and document comparison, built only from your saved document text."
        />
        <Card>
          <EmptyState
            icon={<InsightsIcon className="h-5 w-5" />}
            title="No documents to analyze yet"
            description="Create a workspace, add documents and process them. Then Insights can summarize them, list important terms and compare two documents."
            action={
              <Link to="/documents" className={buttonStyles()}>
                Open Documents
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Insights"
        description="Summaries, topics, key information and document comparison. Every fact keeps an exact citation from your saved text."
        action={
          <Link to="/findings" className={buttonStyles({ variant: 'secondary' })}>
            <BookmarkIcon className="h-4 w-4" />
            Saved findings
          </Link>
        }
      />

      <div className="ui-info-panel flex items-start gap-3.5 p-4 sm:p-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
          <InsightsIcon className="h-[18px] w-[18px]" />
        </div>
        <p className="text-[13px] leading-6 text-slate-600 sm:text-sm">
          Insights uses the saved chunks in this browser and the same embeddings as search. The
          quoted summary, keywords, topics and key facts are exact sentences from your documents.
          The optional local AI summary runs in this browser with {ANSWER_MODEL_NAME}. LocalRAG
          checks every generated sentence against the cited text and drops unsupported sentences.
          No document text leaves this device.
        </p>
      </div>

      {feedback && (
        <Notice
          tone={feedback.tone}
          action={
            feedback.tone === 'success' ? (
              <Link to="/findings" className={buttonStyles({ variant: 'secondary', size: 'sm' })}>
                Open Saved findings
              </Link>
            ) : undefined
          }
        >
          {feedback.text}
        </Notice>
      )}

      <Card className="overflow-hidden">
        <CardHeader
          title="Document analysis"
          description="Choose a document to summarize it and extract its keywords, topics and key information."
          icon={<InsightsIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-5 p-5 sm:p-6">
          <div className="max-w-xl">
            <Field label="Document" htmlFor="insights-document">
              <Select
                id="insights-document"
                value={activeDocId}
                onChange={(event) => setSelectedDocId(event.target.value)}
              >
                {documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {loading && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-4" role="status">
              <div className="ui-skeleton h-3 w-28" />
              <div className="ui-skeleton h-4 w-full" />
              <div className="ui-skeleton h-4 w-5/6" />
              <span className="sr-only">Reading saved document text…</span>
            </div>
          )}

          {loadError && !loading && <Notice tone="warning">{loadError}</Notice>}

          {!loading && insights && summary && (
            <div className="space-y-5">
              <section aria-label="Document summary" className="rounded-2xl border border-slate-200/80 p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                      Summary
                    </h3>
                    <p className="mt-1 text-[13px] leading-5 text-slate-500">
                      {isLocalSummary
                        ? `Written by ${ANSWER_MODEL_NAME} in this browser and checked against the document.`
                        : 'Quoted directly from the most important sentences in the document.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={isLocalSummary ? 'green' : 'slate'}>
                      {isLocalSummary ? 'Local model' : 'Quoted from document'}
                    </Badge>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={summaryLoading}
                      onClick={() =>
                        handleSave(
                          'summary',
                          `Summary of ${selectedDocument?.name ?? summary.documentName}`,
                          summary.sentences.map((sentence) => sentence.text).join(' '),
                          uniqueCitations(summary.sentences.flatMap((sentence) => sentence.citations)),
                        )
                      }
                    >
                      <BookmarkIcon className="h-4 w-4" />
                      Save summary
                    </Button>
                  </div>
                </div>

                {summaryLoading && (
                  <div className="mt-4">
                    <ProcessingStatus
                      title="Creating a summary with the local AI model"
                      stage={summaryStage}
                      percent={summaryPercent}
                      cancelling={summaryCancelling}
                      onCancel={stopSummaryJob}
                    />
                  </div>
                )}

                {summaryNote && !summaryLoading && (
                  <div className="mt-4">
                    <Notice tone="warning">{summaryNote}</Notice>
                  </div>
                )}

                {summary.note && !summaryLoading && (
                  <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-800">
                    {summary.note}
                  </p>
                )}

                {summary.sentences.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">{EMPTY_SUMMARY}</p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {summary.sentences.map((sentence, index) => (
                      <div
                        key={`${index}-${sentence.text.slice(0, 24)}`}
                        className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5"
                      >
                        <p className="whitespace-pre-wrap break-words text-[15px] leading-7 text-slate-700">
                          {sentence.text}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {sentence.citations.map((item, citationIndex) => (
                            <CitationButton
                              key={`${item.chunkId}-${citationIndex}`}
                              citation={item}
                              onOpen={setCitation}
                              label={`Source ${citationIndex + 1}`}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {!summaryLoading && summary.sentences.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
                    {!isLocalSummary ? (
                      <Button variant="secondary" size="sm" onClick={() => void handleLocalSummary()}>
                        {summaryOverride ? 'Try local model again' : 'Generate with local AI model'}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSummaryOverride(null);
                          setSummaryNote(null);
                        }}
                      >
                        Show quoted summary
                      </Button>
                    )}
                    <p className="min-w-[200px] flex-1 text-xs leading-5 text-slate-500">
                      {isLocalSummary
                        ? `Written by ${ANSWER_MODEL_NAME} in this browser from the cited sentences above.`
                        : `Runs in this browser with ${ANSWER_MODEL_NAME}. The model downloads once on first use. If it is unavailable, the quoted summary stays.`}
                    </p>
                  </div>
                )}
              </section>

              <div className="grid gap-5 lg:grid-cols-2">
                <section
                  aria-label="Key information"
                  className="rounded-2xl border border-slate-200/80 p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                      Key information
                    </h3>
                    <Badge tone="amber">{insights.keyFacts.length}</Badge>
                  </div>
                  {insights.keyFacts.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-500">
                      No key facts were found in the saved text.
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-3">
                      {insights.keyFacts.map((fact: KeyFact, index) => (
                        <li key={`${fact.citation.chunkId}-${index}`} className="space-y-2">
                          <QuoteBox citation={fact.citation} onOpen={setCitation} />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Badge tone="amber">{fact.reason}</Badge>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                handleSave(
                                  'key-fact',
                                  `Key information from ${selectedDocument?.name ?? fact.citation.documentName}`,
                                  `${fact.text} (${fact.reason.toLowerCase()})`,
                                  [fact.citation],
                                )
                              }
                            >
                              <BookmarkIcon className="h-4 w-4" />
                              Save key information
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <div className="space-y-5">
                  <section
                    aria-label="Topics"
                    className="rounded-2xl border border-slate-200/80 p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                        Important topics
                      </h3>
                      <Badge tone="violet">{insights.topics.length}</Badge>
                    </div>
                    {insights.topics.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">
                        No repeated topics were found in the saved text.
                      </p>
                    ) : (
                      <ul className="mt-3 flex flex-wrap gap-2">
                        {insights.topics.map((topic: TopicItem) => (
                          <li key={topic.stem} className="flex max-w-full">
                            <button
                              type="button"
                              onClick={() => setCitation(topic.citation)}
                              title={`“${topic.citation.quote}”`}
                              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-3 py-1 text-xs font-semibold text-violet-700 transition-colors hover:bg-violet-100"
                            >
                              <span className="sr-only">Open topic citation: </span>
                              <span className="truncate">{topic.term}</span>
                              <span className="text-xs font-medium text-violet-700">{topic.count}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-3 text-xs leading-5 text-slate-500">
                      Open a topic to see its cited sentence.
                    </p>
                  </section>

                  <section
                    aria-label="Keywords"
                    className="rounded-2xl border border-slate-200/80 p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                        Keywords
                      </h3>
                      <Badge tone="green">{insights.keywords.length}</Badge>
                    </div>
                    {insights.keywords.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">
                        No keywords were found in the saved text.
                      </p>
                    ) : (
                      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                        {insights.keywords.map((keyword: TopicItem) => (
                          <li
                            key={keyword.stem}
                            className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/60 px-3 py-2"
                          >
                            <button
                              type="button"
                              onClick={() => setCitation(keyword.citation)}
                              title={`“${keyword.citation.quote}”`}
                              className="min-w-0 flex-1 truncate text-left text-sm font-medium text-slate-700 hover:text-indigo-800"
                            >
                              <span className="sr-only">Open keyword citation: </span>
                              {keyword.term}{' '}
                              <span className="text-xs font-normal text-slate-500">
                                ×{keyword.count}
                              </span>
                            </button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Save keyword ${keyword.term}`}
                              onClick={() =>
                                handleSave(
                                  'topic',
                                  `Keyword: ${keyword.term}`,
                                  `The keyword “${keyword.term}” appears ${keyword.count} ${keyword.count === 1 ? 'time' : 'times'} in ${selectedDocument?.name ?? keyword.citation.documentName}.`,
                                  [keyword.citation],
                                )
                              }
                            >
                              <BookmarkIcon className="h-4 w-4" />
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Compare documents"
          description="Find shared topics, similar passages, different values and points that appear in only one document. Every result quotes both saved documents."
          icon={<ScaleIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-5 p-5 sm:p-6">
          {documents.length < 2 ? (
            <Notice tone="info">
              Add at least two processed documents to compare them. You have {documents.length}{' '}
              {documents.length === 1 ? 'document' : 'documents'} in this browser.
            </Notice>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <Field label="First document" htmlFor="compare-a">
                  <Select
                    id="compare-a"
                    value={activeCompareA}
                    onChange={(event) => setCompareA(event.target.value)}
                  >
                    {documents.map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Second document" htmlFor="compare-b">
                  <Select
                    id="compare-b"
                    value={activeCompareB}
                    onChange={(event) => setCompareB(event.target.value)}
                  >
                    {documents
                      .filter((doc) => doc.id !== activeCompareA)
                      .map((doc) => (
                        <option key={doc.id} value={doc.id}>
                          {doc.name}
                        </option>
                      ))}
                  </Select>
                </Field>
                <Button
                  className="h-[42px] w-full sm:w-auto"
                  disabled={comparing || activeCompareA === activeCompareB}
                  onClick={() => void handleCompare()}
                >
                  <ScaleIcon className="h-4 w-4" />
                  {comparing ? 'Comparing…' : 'Compare documents'}
                </Button>
              </div>

              {compareError && <Notice tone="warning">{compareError}</Notice>}

              {comparing && (
                <div className="space-y-3 rounded-xl border border-slate-200 p-4" role="status">
                  <div className="ui-skeleton h-3 w-32" />
                  <div className="ui-skeleton h-4 w-full" />
                  <div className="ui-skeleton h-4 w-5/6" />
                  <span className="sr-only">Comparing saved documents…</span>
                </div>
              )}

              {comparison && !comparing && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="indigo">
                        Text similarity {formatPercent(comparison.lexicalSimilarity)}
                      </Badge>
                      <Badge tone={comparison.embeddingSimilarity !== null ? 'green' : 'slate'}>
                        {comparison.embeddingSimilarity !== null
                          ? `Best meaning similarity ${formatPercent(comparison.embeddingSimilarity)}`
                          : 'Meaning similarity not available'}
                      </Badge>
                      <Badge>
                        {comparison.sentenceCountA} sentences vs {comparison.sentenceCountB}
                      </Badge>
                    </div>
                    <Button variant="secondary" size="sm" onClick={handleSaveComparison}>
                      <BookmarkIcon className="h-4 w-4" />
                      Save comparison
                    </Button>
                  </div>

                  {comparison.note && (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-800">
                      {comparison.note}
                    </p>
                  )}

                  <section aria-label="Shared topics">
                    <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                      Shared topics
                    </h3>
                    {comparison.sharedTopics.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">
                        No shared topics were found in both documents.
                      </p>
                    ) : (
                      <ul className="mt-3 grid gap-3 lg:grid-cols-2">
                        {comparison.sharedTopics.map((topic: SharedTopic) => (
                          <li
                            key={topic.stem}
                            className="rounded-xl border border-slate-200/80 p-3.5"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge tone="violet">{topic.term}</Badge>
                              <span className="text-xs text-slate-500">
                                {topic.left.count} in {comparison.documentA.name} ·{' '}
                                {topic.right.count} in {comparison.documentB.name}
                              </span>
                            </div>
                            <div className="mt-2.5 grid gap-2">
                              <QuoteBox citation={topic.left.citation} onOpen={setCitation} />
                              <QuoteBox citation={topic.right.citation} onOpen={setCitation} />
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section aria-label="Different values">
                    <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                      Different values
                    </h3>
                    {comparison.valueDifferences.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">
                        No sentences with similar wording and different numbers were found.
                      </p>
                    ) : (
                      <ul className="mt-3 space-y-3">
                        {comparison.valueDifferences.map(
                          (diff: ComparisonValueDifference, index) => (
                            <li
                              key={`${diff.left.chunkId}-${index}`}
                              className="grid gap-3 rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 lg:grid-cols-2"
                            >
                              <div>
                                <p className="text-xs font-semibold text-slate-600">
                                  {comparison.documentA.name} · values:{' '}
                                  {diff.leftValues.join(', ')}
                                </p>
                                <div className="mt-2">
                                  <QuoteBox citation={diff.left} onOpen={setCitation} />
                                </div>
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-slate-600">
                                  {comparison.documentB.name} · values:{' '}
                                  {diff.rightValues.join(', ')}
                                </p>
                                <div className="mt-2">
                                  <QuoteBox citation={diff.right} onOpen={setCitation} />
                                </div>
                              </div>
                            </li>
                          ),
                        )}
                      </ul>
                    )}
                  </section>

                  <section aria-label="Similar passages">
                    <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                      Similar passages
                    </h3>
                    {comparison.similarities.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">
                        No similar passages were found in both documents.
                      </p>
                    ) : (
                      <ul className="mt-3 space-y-3">
                        {comparison.similarities.map(
                          (match: ComparisonMatch, index) => (
                            <li
                              key={`${match.left.chunkId}-${index}`}
                              className="grid gap-3 rounded-xl border border-slate-200/80 p-3.5 lg:grid-cols-2"
                            >
                              <div>
                                <p className="text-xs font-semibold text-slate-600">
                                  {comparison.documentA.name} · word overlap{' '}
                                  {formatPercent(match.textScore)}
                                  {match.meaningScore !== null
                                    ? ` · meaning ${formatPercent(match.meaningScore)}`
                                    : ''}
                                </p>
                                <div className="mt-2">
                                  <QuoteBox citation={match.left} onOpen={setCitation} />
                                </div>
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-slate-600">
                                  {comparison.documentB.name}
                                </p>
                                <div className="mt-2">
                                  <QuoteBox citation={match.right} onOpen={setCitation} />
                                </div>
                              </div>
                            </li>
                          ),
                        )}
                      </ul>
                    )}
                  </section>

                  <div className="grid gap-5 lg:grid-cols-2">
                    {(
                      [
                        {
                          name: comparison.documentA.name,
                          topics: comparison.onlyInA,
                          points: comparison.onlyInAKeyPoints,
                          other: comparison.documentB.name,
                        },
                        {
                          name: comparison.documentB.name,
                          topics: comparison.onlyInB,
                          points: comparison.onlyInBKeyPoints,
                          other: comparison.documentA.name,
                        },
                      ] as const
                    ).map((side) => (
                      <section
                        key={side.name}
                        aria-label={`Only in ${side.name}`}
                        className="rounded-2xl border border-slate-200/80 p-4 sm:p-5"
                      >
                        <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                          Only in {side.name}
                        </h3>
                        <p className="mt-1 text-xs leading-5 text-slate-500">
                          Topics and points that do not appear in {side.other}.
                        </p>
                        {side.topics.length > 0 && (
                          <ul className="mt-3 flex flex-wrap gap-2">
                            {side.topics.map((topic) => (
                              <li key={topic.stem}>
                                <button
                                  type="button"
                                  onClick={() => setCitation(topic.citation)}
                                  title={`“${topic.citation.quote}”`}
                                  className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-100"
                                >
                                  <span className="sr-only">Open topic citation: </span>
                                  {topic.term}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {side.points.length === 0 ? (
                          <p className="mt-3 text-sm text-slate-500">
                            No unique key points were found.
                          </p>
                        ) : (
                          <ul className="mt-3 space-y-2.5">
                            {side.points.map((point, index) => (
                              <li key={`${point.citation.chunkId}-${index}`}>
                                <QuoteBox citation={point.citation} onOpen={setCitation} />
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    ))}
                  </div>

                  {comparison.onlyInA.length === 0 &&
                    comparison.onlyInB.length === 0 &&
                    comparison.onlyInAKeyPoints.length === 0 &&
                    comparison.onlyInBKeyPoints.length === 0 && (
                      <p className="text-sm text-slate-500">
                        LocalRAG found no clear differences in topics or key points. Check the
                        quoted passages above for small word changes.
                      </p>
                    )}
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      <CitationDialog citation={citation} onClose={() => setCitation(null)} />
    </div>
  );
}
