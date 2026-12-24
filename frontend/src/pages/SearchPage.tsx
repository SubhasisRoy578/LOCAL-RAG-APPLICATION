import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonStyles } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select } from '@/components/ui/FormControls';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { HistoryIcon, InfoIcon, SearchIcon, TrashIcon } from '@/components/icons';
import { ProcessingStatus } from '@/components/documents/ProcessingStatus';
import { DocumentViewer } from '@/components/search/DocumentViewer';
import { AnswerCard } from '@/components/search/AnswerCard';
import { useApp } from '@/context/AppContext';
import { KIND_LABEL } from '@/lib/files';
import { EmbeddingCancelledError, type EmbeddingProgress } from '@/lib/embeddings';
import {
  SearchError,
  formatMatchScores,
  hybridSearch,
  keywordSearch,
  matchModeLabel,
  type SearchMatch,
  type SearchOptions,
  type SearchOutcome,
} from '@/lib/search';
import {
  EMBEDDING_MODEL_ID,
  EMBEDDING_MODEL_NAME,
} from '@/lib/embeddingConfig';
import { ANSWER_MODEL_ID, ANSWER_MODEL_NAME } from '@/lib/answerConfig';
import { isModelDownloaded } from '@/lib/modelStatus';
import {
  DATE_FILTER_LABEL,
  DATE_FILTER_OPTIONS,
  FILE_TYPE_LABEL,
  FILE_TYPE_OPTIONS,
  PAGE_SIZE,
  SORT_LABEL,
  SORT_OPTIONS,
  filterMatches,
  isFilterActive,
  nextVisibleCount,
  sliceForLoadMore,
  sortMatches,
} from '@/lib/searchFilters';
import { buildHighlightedSnippet } from '@/lib/highlight';
import { recordAnalyticsEvent } from '@/lib/analytics';
import {
  AnswerCancelledError,
  MAX_ANSWER_SOURCES,
  buildExtractiveAnswer,
  generateGroundedAnswer,
  type AnswerCitation,
  type GeneratedAnswer,
} from '@/lib/answer';
import { localAnswerClient, localAnswerGenerator } from '@/lib/answerModel';
import {
  addSearchHistory,
  loadSearchHistory,
  removeSearchHistory,
  saveSearchHistory,
} from '@/lib/searchHistory';
import type {
  SearchDateFilterOption,
  SearchFileTypeFilter,
  SearchFilterValues,
  SearchHistoryEntry,
  SearchSortOption,
} from '@/types';

interface Feedback {
  tone: 'error' | 'warning';
  text: string;
}

interface SearchJob {
  controller: AbortController;
}

interface SearchRequest {
  query: string;
  /** Workspace id, or 'all'. */
  workspaceId: string;
  /** Document id, or 'all'. */
  documentId: string;
  /** Selected document ids for a multi-document search. Empty means all documents. */
  documentIds: string[];
  fileType: SearchFileTypeFilter;
  dateFilter: SearchDateFilterOption;
  dateFrom: string;
  dateTo: string;
  sort: SearchSortOption;
}

interface ViewerTarget {
  match: SearchMatch;
  highlightText?: string;
}

const SNIPPET_LENGTH = 320;

function formatHistoryTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function describeQueryProgress(progress: EmbeddingProgress): {
  stage: string;
  percent: number;
} {
  switch (progress.stage) {
    case 'download':
      return {
        stage: progress.message,
        percent: 10 + Math.round(progress.percent * 0.4),
      };
    case 'loading':
      return { stage: progress.message, percent: 15 };
    case 'embedding':
      return progress.done > 0
        ? { stage: 'Combining keyword and meaning results', percent: 80 }
        : { stage: progress.message, percent: 30 };
    case 'retrying':
      return { stage: progress.message, percent: 20 };
  }
}

const MODE_TONE: Record<SearchMatch['mode'], 'green' | 'indigo' | 'amber'> = {
  both: 'green',
  semantic: 'indigo',
  keyword: 'amber',
};

export function SearchPage() {
  const { workspaces, documents } = useApp();

  const [scope, setScope] = useState('all');
  const [documentFilter, setDocumentFilter] = useState('all');
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([]);
  const [fileType, setFileType] = useState<SearchFileTypeFilter>('all');
  const [dateFilter, setDateFilter] = useState<SearchDateFilterOption>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sort, setSort] = useState<SearchSortOption>('relevance');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [stage, setStage] = useState('');
  const [percent, setPercent] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [retryable, setRetryable] = useState(false);
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const [viewerTarget, setViewerTarget] = useState<ViewerTarget | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [history, setHistory] = useState<SearchHistoryEntry[]>(() => loadSearchHistory());
  const [localAnswerState, setLocalAnswerState] = useState<{
    outcome: SearchOutcome;
    filterKey: string;
    answer: GeneratedAnswer;
  } | null>(null);
  const [answerLoading, setAnswerLoading] = useState(false);
  const [answerCancelling, setAnswerCancelling] = useState(false);
  const [answerStage, setAnswerStage] = useState('');
  const [answerPercent, setAnswerPercent] = useState(0);
  const [answerNotice, setAnswerNotice] = useState<string | null>(null);
  const jobRef = useRef<SearchJob | null>(null);
  const lastRequestRef = useRef<SearchRequest | null>(null);
  const answerJobRef = useRef<AbortController | null>(null);

  const activeScope =
    scope !== 'all' && workspaces.some((workspace) => workspace.id === scope) ? scope : 'all';

  const scopeDocuments = useMemo(
    () =>
      documents.filter((doc) => activeScope === 'all' || doc.workspaceId === activeScope),
    [documents, activeScope],
  );

  const activeDocument =
    documentFilter !== 'all' && scopeDocuments.some((doc) => doc.id === documentFilter)
      ? documentFilter
      : 'all';

  const activeSelectedIds = useMemo(() => {
    const valid = new Set(scopeDocuments.map((doc) => doc.id));
    return selectedDocumentIds.filter((id) => valid.has(id));
  }, [selectedDocumentIds, scopeDocuments]);

  const toggleSelectedDocument = (id: string, checked: boolean) => {
    if (checked) setDocumentFilter('all');
    setSelectedDocumentIds((prev) =>
      checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id),
    );
  };

  // Stop an active search or local answer when the page closes.
  useEffect(() => {
    return () => {
      const job = jobRef.current;
      if (job) {
        job.controller.abort();
        jobRef.current = null;
      }
      const answerJob = answerJobRef.current;
      answerJobRef.current = null;
      answerJob?.abort();
      localAnswerClient.dispose();
    };
  }, []);

  // Save search history in this browser only.
  useEffect(() => {
    saveSearchHistory(history);
  }, [history]);

  // Start again at the first page when the results or filters change.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [outcome, sort, fileType, dateFilter, dateFrom, dateTo, documentFilter]);

  const filterValues = useMemo<SearchFilterValues>(
    () => ({ fileType, dateFilter, dateFrom, dateTo }),
    [fileType, dateFilter, dateFrom, dateTo],
  );
  const filterKey = `${fileType}|${dateFilter}|${dateFrom}|${dateTo}`;

  // File type and date filters apply to the current results at once. No new
  // search is needed, so large result lists stay responsive.
  const filteredMatchesRelevance = useMemo(() => {
    if (!outcome) return [];
    const now = new Date();
    return filterMatches(outcome.matches, filterValues, now);
  }, [outcome, filterValues]);

  const filteredMatches = useMemo(
    () => sortMatches(filteredMatchesRelevance, sort),
    [filteredMatchesRelevance, sort],
  );

  const visible = useMemo(
    () => sliceForLoadMore(filteredMatches, visibleCount),
    [filteredMatches, visibleCount],
  );

  const localAnswer =
    localAnswerState &&
    localAnswerState.outcome === outcome &&
    localAnswerState.filterKey === filterKey
      ? localAnswerState.answer
      : null;

  const extractiveAnswer = useMemo(() => {
    if (!outcome) return null;
    return buildExtractiveAnswer(outcome.query, filteredMatchesRelevance);
  }, [outcome, filteredMatchesRelevance]);
  const displayedAnswer = localAnswer ?? extractiveAnswer;

  // Cancel a local answer job when the results or filters change.
  useEffect(() => {
    const answerJob = answerJobRef.current;
    if (answerJob) {
      answerJobRef.current = null;
      answerJob.abort();
      localAnswerClient.cancel();
      setAnswerLoading(false);
      setAnswerCancelling(false);
      setAnswerStage('');
    }
    setLocalAnswerState(null);
    setAnswerNotice(null);
  }, [outcome, filterKey]);

  const hasActiveControls =
    activeDocument !== 'all' ||
    activeSelectedIds.length > 0 ||
    isFilterActive(filterValues) ||
    sort !== 'relevance';

  const sortDescription =
    sort === 'relevance'
      ? 'ranked by relevance'
      : sort === 'newest'
        ? 'sorted by document date, newest first'
        : 'sorted by document date, oldest first';

  const workspaceName = (id: string) =>
    workspaces.find((workspace) => workspace.id === id)?.name ?? 'Unknown workspace';

  const resolveWorkspaceId = (value: string) =>
    value !== 'all' && workspaces.some((workspace) => workspace.id === value) ? value : 'all';

  const resolveDocumentId = (value: string, workspaceId: string) => {
    if (value === 'all') return 'all';
    const doc = documents.find((item) => item.id === value);
    if (!doc) return 'all';
    if (workspaceId !== 'all' && doc.workspaceId !== workspaceId) return 'all';
    return value;
  };

  const resolveDocumentIds = (ids: string[] | undefined, workspaceId: string) =>
    (ids ?? []).filter((id) => {
      const doc = documents.find((item) => item.id === id);
      if (!doc) return false;
      return workspaceId === 'all' || doc.workspaceId === workspaceId;
    });

  const scopeLabel = (value: SearchOutcome) => {
    if (value.documentIds.length > 0) {
      const names = value.documentIds
        .map((id) => documents.find((item) => item.id === id)?.name)
        .filter((name): name is string => Boolean(name));
      if (names.length === 1) return `document ${names[0]}`;
      return `${names.length || value.documentIds.length} selected documents`;
    }
    if (value.documentId) {
      const doc = documents.find((item) => item.id === value.documentId);
      return doc ? `document ${doc.name}` : 'the selected document';
    }
    return value.scope === 'all' ? 'all documents' : workspaceName(value.scope);
  };

  const describeHistoryEntry = (entry: SearchHistoryEntry): string => {
    const parts: string[] = [];
    parts.push(
      entry.workspaceId === 'all' ? 'All workspaces' : workspaceName(entry.workspaceId),
    );
    if (entry.documentId !== 'all') {
      const doc = documents.find((item) => item.id === entry.documentId);
      parts.push(doc ? doc.name : 'Removed document');
    }
    if (entry.documentIds && entry.documentIds.length > 0) {
      parts.push(
        entry.documentIds.length === 1
          ? '1 selected document'
          : `${entry.documentIds.length} selected documents`,
      );
    }
    if (entry.fileType !== 'all') parts.push(FILE_TYPE_LABEL[entry.fileType]);
    if (entry.dateFilter !== 'all') {
      const range =
        entry.dateFilter === 'custom'
          ? ` (${entry.dateFrom || '…'} to ${entry.dateTo || '…'})`
          : '';
      parts.push(`${DATE_FILTER_LABEL[entry.dateFilter]}${range}`);
    }
    parts.push(`Sort: ${SORT_LABEL[entry.sort]}`);
    parts.push(`${entry.resultCount} ${entry.resultCount === 1 ? 'result' : 'results'}`);
    const time = formatHistoryTime(entry.searchedAt);
    if (time) parts.push(time);
    return parts.join(' · ');
  };

  const applyRequestToForm = (request: SearchRequest) => {
    setQuery(request.query);
    setScope(request.workspaceId);
    setDocumentFilter(request.documentId);
    setSelectedDocumentIds(request.documentIds);
    setFileType(request.fileType);
    setDateFilter(request.dateFilter);
    setDateFrom(request.dateFrom);
    setDateTo(request.dateTo);
    setSort(request.sort);
  };

  const handleWorkspaceChange = (value: string) => {
    setScope(value);
    setDocumentFilter('all');
    setSelectedDocumentIds([]);
  };

  const resetFilters = () => {
    setDocumentFilter('all');
    setSelectedDocumentIds([]);
    setFileType('all');
    setDateFilter('all');
    setDateFrom('');
    setDateTo('');
    setSort('relevance');
  };

  const handleCancel = () => {
    const job = jobRef.current;
    if (!job) return;
    job.controller.abort();
    setCancelRequested(true);
    setStage('Cancelling…');
    setOutcome(null);
    setRetryable(false);
    setFeedback({ tone: 'warning', text: 'Search was cancelled.' });
  };

  const stopAnswerJob = (showNotice: boolean) => {
    const controller = answerJobRef.current;
    if (!controller) return;
    answerJobRef.current = null;
    controller.abort();
    localAnswerClient.cancel();
    setAnswerLoading(false);
    setAnswerCancelling(false);
    setAnswerStage('');
    if (showNotice) setAnswerNotice('Answer generation was cancelled. The quoted answer is shown.');
  };

  const handleCancelAnswer = () => {
    const controller = answerJobRef.current;
    if (!controller) return;
    answerJobRef.current = null;
    setAnswerCancelling(true);
    setAnswerStage('Cancelling…');
    controller.abort();
    localAnswerClient.cancel();
    setAnswerLoading(false);
    setAnswerCancelling(false);
    setAnswerStage('');
    setAnswerNotice('Answer generation was cancelled. The quoted answer is shown.');
  };

  const runSearch = async (request: SearchRequest) => {
    if (searching) return;
    const text = request.query.trim();
    if (!text) {
      setFeedback({ tone: 'error', text: 'Type a question or some words to search.' });
      setRetryable(false);
      setOutcome(null);
      return;
    }

    const normalizedRequest: SearchRequest = { ...request, query: text };
    lastRequestRef.current = normalizedRequest;

    stopAnswerJob(false);
    setLocalAnswerState(null);
    setAnswerNotice(null);

    const controller = new AbortController();
    const job: SearchJob = { controller };
    jobRef.current = job;

    setSearching(true);
    setCancelRequested(false);
    setFeedback(null);
    setRetryable(false);
    setOutcome(null);
    setStage('Running keyword search');
    setPercent(5);
    const searchStartedAt = performance.now();

    try {
      const searchOptions: SearchOptions = {
        workspaceId: request.workspaceId === 'all' ? null : request.workspaceId,
        documentId: request.documentId === 'all' ? null : request.documentId,
        documentIds: request.documentIds.length > 0 ? request.documentIds : null,
        // Keep every match so sorting, filters and load-more work on the full
        // result list. The page renders only a small visible slice.
        limit: Number.MAX_SAFE_INTEGER,
        signal: controller.signal,
        onProgress: (progress) => {
          if (controller.signal.aborted) return;
          const mapped = describeQueryProgress(progress);
          setStage(mapped.stage);
          setPercent((prev) => Math.max(prev, mapped.percent));
        },
      };
      // Offline without the embedding model: use keyword search only.
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const keywordOnlyOffline =
        offline && !(await isModelDownloaded(EMBEDDING_MODEL_ID, EMBEDDING_MODEL_NAME));
      if (controller.signal.aborted || jobRef.current !== job) return;
      if (keywordOnlyOffline) {
        setStage('Running keyword search offline');
        setPercent(50);
      }
      const result = keywordOnlyOffline
        ? await keywordSearch(text, documents, searchOptions)
        : await hybridSearch(text, documents, searchOptions);
      if (jobRef.current !== job) return;
      if (!controller.signal.aborted) {
        setPercent(100);
        setOutcome(result);
        if (keywordOnlyOffline) {
          setFeedback({
            tone: 'warning',
            text: 'You are offline and the embedding model is not saved in this browser, so this search used keywords only. Connect to the internet and download the model in Settings to search by meaning offline.',
          });
        }
        const now = new Date();
        const resultCount = filterMatches(
          result.matches,
          {
            fileType: request.fileType,
            dateFilter: request.dateFilter,
            dateFrom: request.dateFrom,
            dateTo: request.dateTo,
          },
          now,
        ).length;
        setHistory((prev) =>
          addSearchHistory(
            prev,
            {
              query: text,
              workspaceId: request.workspaceId,
              documentId: request.documentId,
              documentIds: request.documentIds,
              fileType: request.fileType,
              dateFilter: request.dateFilter,
              dateFrom: request.dateFrom,
              dateTo: request.dateTo,
              sort: request.sort,
              resultCount,
            },
            now,
          ),
        );
        recordAnalyticsEvent(
          {
            type: 'search',
            query: text,
            durationMs: Math.max(0, Math.round(performance.now() - searchStartedAt)),
            resultCount,
            scope:
              request.documentIds.length > 0
                ? 'documents'
                : request.documentId !== 'all'
                  ? 'document'
                  : request.workspaceId !== 'all'
                    ? 'workspace'
                    : 'all',
          },
          now,
        );
      }
    } catch (error) {
      if (jobRef.current !== job) return;
      if (error instanceof EmbeddingCancelledError) {
        setFeedback({ tone: 'warning', text: 'Search was cancelled.' });
      } else if (error instanceof SearchError) {
        setFeedback({ tone: 'error', text: error.message });
        setRetryable(true);
      } else {
        setFeedback({
          tone: 'error',
          text: 'Search failed. Check this browser’s storage and try again.',
        });
        setRetryable(true);
      }
    } finally {
      if (jobRef.current === job) {
        jobRef.current = null;
        setSearching(false);
        setCancelRequested(false);
      }
    }
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runSearch({
      query,
      workspaceId: activeScope,
      documentId: activeDocument,
      documentIds: activeSelectedIds,
      fileType,
      dateFilter,
      dateFrom,
      dateTo,
      sort,
    });
  };

  const handleRetry = () => {
    const request = lastRequestRef.current;
    if (!request || searching) return;
    const workspaceId = resolveWorkspaceId(request.workspaceId);
    const documentId = resolveDocumentId(request.documentId, workspaceId);
    const documentIds = resolveDocumentIds(request.documentIds, workspaceId);
    const next = { ...request, workspaceId, documentId, documentIds };
    applyRequestToForm(next);
    void runSearch(next);
  };

  const handleHistorySelect = (entry: SearchHistoryEntry) => {
    if (searching) return;
    const workspaceId = resolveWorkspaceId(entry.workspaceId);
    const documentId = resolveDocumentId(entry.documentId, workspaceId);
    const documentIds = resolveDocumentIds(entry.documentIds, workspaceId);
    const request: SearchRequest = {
      query: entry.query,
      workspaceId,
      documentId,
      documentIds,
      fileType: entry.fileType,
      dateFilter: entry.dateFilter,
      dateFrom: entry.dateFrom,
      dateTo: entry.dateTo,
      sort: entry.sort,
    };
    applyRequestToForm(request);
    void runSearch(request);
  };

  const handleOpenCitation = (citation: AnswerCitation) => {
    const match = outcome?.matches.find((item) => item.chunk.id === citation.chunkId);
    if (!match) return;
    setViewerTarget({ match, highlightText: citation.quote });
  };

  const handleLocalAnswer = async () => {
    if (!outcome || searching || answerLoading) return;
    if (filteredMatchesRelevance.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const downloaded = await isModelDownloaded(ANSWER_MODEL_ID, ANSWER_MODEL_NAME);
      if (!downloaded) {
        setAnswerNotice(
          'You are offline and the local answer model is not saved in this browser. Connect to the internet and download the model in Settings to write answers offline. The quoted answer stays available.',
        );
        return;
      }
    }
    if (answerJobRef.current) stopAnswerJob(false);
    const currentOutcome = outcome;
    const currentFilterKey = filterKey;
    const controller = new AbortController();
    answerJobRef.current = controller;
    setLocalAnswerState(null);
    setAnswerNotice(null);
    setAnswerLoading(true);
    setAnswerCancelling(false);
    setAnswerStage('Preparing sources for the local model');
    setAnswerPercent(5);

    try {
      const result = await generateGroundedAnswer(currentOutcome.query, filteredMatchesRelevance, {
        useLocalModel: true,
        generator: localAnswerGenerator,
        signal: controller.signal,
        maxSources: MAX_ANSWER_SOURCES,
        onProgress: (progress) => {
          if (controller.signal.aborted) return;
          setAnswerStage(progress.stage);
          setAnswerPercent((prev) => Math.max(prev, progress.percent));
        },
      });
      if (answerJobRef.current !== controller) return;
      setAnswerPercent(100);
      setLocalAnswerState({
        outcome: currentOutcome,
        filterKey: currentFilterKey,
        answer: result,
      });
    } catch (error) {
      if (answerJobRef.current !== controller) return;
      if (error instanceof AnswerCancelledError) {
        setAnswerNotice('Answer generation was cancelled. The quoted answer is shown.');
      } else {
        setAnswerNotice('The local model could not create an answer. The quoted answer is shown.');
      }
    } finally {
      if (answerJobRef.current === controller) {
        answerJobRef.current = null;
        setAnswerLoading(false);
        setAnswerCancelling(false);
      }
    }
  };

  const handleRemoveHistory = (id: string) => {
    setHistory((prev) => removeSearchHistory(prev, id));
  };

  const handleClearHistory = () => {
    setHistory([]);
  };

  const skippedNote = useMemo(() => {
    if (!outcome || outcome.skippedDocumentCount <= 0) return null;
    if (outcome.scopeDocumentCount === 0) return null;
    if (outcome.searchedChunkCount === 0) return null;
    const count = outcome.skippedDocumentCount;
    return `${count} ${count === 1 ? 'document' : 'documents'} in this scope ${
      count === 1 ? 'has' : 'have'
    } no embeddings and ${count === 1 ? 'was' : 'were'} searched by keywords only.`;
  }, [outcome]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Search"
        description="Find document chunks by keywords, by meaning, or by both, and build an answer from them."
      />

      <div className="ui-info-panel flex items-start gap-3.5 p-4 sm:p-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
          <InfoIcon className="h-[18px] w-[18px]" />
        </div>
        <p className="text-[13px] leading-6 text-slate-600 sm:text-sm">
          Hybrid search runs on this device. BM25 keyword search finds exact words. Semantic
          search turns your query into an embedding with the all-MiniLM-L6-v2 model and compares
          it with saved chunk embeddings. Both ranked lists are merged with Reciprocal Rank
          Fusion (RRF). Answers are built locally from the top chunks. A small local model can
          write an answer on demand; if it is unavailable, LocalRAG quotes the source text. No
          text leaves your browser.
        </p>
      </div>

      <Card className="overflow-hidden">
        <div className="p-5 sm:p-6">
        <form onSubmit={handleSearch} className="space-y-5">
          <div className="grid gap-3 lg:grid-cols-[1fr_auto] lg:items-end">
            <Field label="Query" htmlFor="search-query">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-500" />
                <input
                  id="search-query"
                  type="search"
                  value={query}
                  disabled={searching}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="What do you want to find?"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-[var(--surface)] pl-10 pr-3.5 text-sm text-slate-900 shadow-sm transition-colors placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/60 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500"
                />
              </div>
            </Field>

            <Button
              type="submit"
              className="h-11 w-full lg:w-auto"
              disabled={searching || query.trim().length === 0}
            >
              <SearchIcon className="h-4 w-4" />
              {searching ? 'Searching…' : 'Search'}
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Workspace" htmlFor="search-scope">
              <Select
                id="search-scope"
                value={activeScope}
                disabled={searching}
                onChange={(event) => handleWorkspaceChange(event.target.value)}
              >
                <option value="all">All workspaces</option>
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Document" htmlFor="search-document">
              <Select
                id="search-document"
                value={activeDocument}
                disabled={searching || scopeDocuments.length === 0}
                onChange={(event) => {
                  const value = event.target.value;
                  setDocumentFilter(value);
                  if (value !== 'all') setSelectedDocumentIds([]);
                }}
              >
                <option value="all">
                  {activeScope === 'all' ? 'All documents' : 'All in workspace'}
                </option>
                {scopeDocuments.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="File type" htmlFor="search-file-type">
              <Select
                id="search-file-type"
                value={fileType}
                disabled={searching}
                onChange={(event) =>
                  setFileType(event.target.value as SearchFileTypeFilter)
                }
              >
                {FILE_TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {FILE_TYPE_LABEL[option]}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Date added" htmlFor="search-date-filter">
              <Select
                id="search-date-filter"
                value={dateFilter}
                disabled={searching}
                onChange={(event) =>
                  setDateFilter(event.target.value as SearchDateFilterOption)
                }
              >
                {DATE_FILTER_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {DATE_FILTER_LABEL[option]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {scopeDocuments.length > 0 && (
            <fieldset className="rounded-2xl border border-slate-200/80 bg-slate-50/40 p-3.5 sm:p-4">
              <legend className="px-1 text-[13px] font-semibold tracking-[-0.005em] text-slate-700">
                Search in selected documents
              </legend>
              <p className="text-xs leading-5 text-slate-500">
                Tick two or more documents to search them together. Leave all boxes clear to
                search every document in the current scope.
              </p>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {scopeDocuments.map((doc) => {
                  const checked = activeSelectedIds.includes(doc.id);
                  return (
                    <label
                      key={doc.id}
                      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-[var(--surface)] px-3 py-2 text-sm text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/30"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={searching}
                        onChange={(event) =>
                          toggleSelectedDocument(doc.id, event.target.checked)
                        }
                        aria-label={`Search in ${doc.name}`}
                        className="h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500/40"
                      />
                      <span className="min-w-0 flex-1 truncate" title={doc.name}>
                        {doc.name}
                      </span>
                    </label>
                  );
                })}
              </div>
              {activeSelectedIds.length > 0 && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-indigo-700">
                    Searching {activeSelectedIds.length} selected{' '}
                    {activeSelectedIds.length === 1 ? 'document' : 'documents'} together.
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={searching}
                    onClick={() => setSelectedDocumentIds([])}
                  >
                    Clear document selection
                  </Button>
                </div>
              )}
            </fieldset>
          )}

          {dateFilter === 'custom' && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="From date" htmlFor="search-date-from">
                <Input
                  id="search-date-from"
                  type="date"
                  value={dateFrom}
                  disabled={searching}
                  onChange={(event) => setDateFrom(event.target.value)}
                />
              </Field>
              <Field label="To date" htmlFor="search-date-to">
                <Input
                  id="search-date-to"
                  type="date"
                  value={dateTo}
                  disabled={searching}
                  onChange={(event) => setDateTo(event.target.value)}
                />
              </Field>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-52">
              <Field label="Sort by" htmlFor="search-sort">
                <Select
                  id="search-sort"
                  value={sort}
                  disabled={searching}
                  onChange={(event) => setSort(event.target.value as SearchSortOption)}
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {SORT_LABEL[option]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {hasActiveControls && (
              <Button
                type="button"
                variant="secondary"
                onClick={resetFilters}
                disabled={searching}
              >
                Reset filters
              </Button>
            )}
          </div>
        </form>

        {searching && (
          <div className="mt-5">
            <ProcessingStatus
              title="Searching your documents"
              stage={stage}
              percent={percent}
              cancelling={cancelRequested}
              onCancel={handleCancel}
            />
          </div>
        )}
        </div>
      </Card>

      {feedback && (
        <Notice
          tone={feedback.tone}
          action={
            feedback.tone === 'error' && retryable && !searching ? (
              <Button variant="secondary" size="sm" onClick={handleRetry}>
                Try again
              </Button>
            ) : undefined
          }
        >
          {feedback.text}
        </Notice>
      )}

      {!searching && outcome && displayedAnswer && (
        <AnswerCard
          answer={displayedAnswer}
          loading={answerLoading}
          cancelling={answerCancelling}
          stage={answerStage}
          percent={answerPercent}
          notice={answerNotice}
          hasLocalAnswer={localAnswer !== null}
          localSucceeded={localAnswer?.method === 'local-model'}
          onGenerateLocal={() => void handleLocalAnswer()}
          onCancel={handleCancelAnswer}
          onShowQuoted={() => {
            setLocalAnswerState(null);
            setAnswerNotice(null);
          }}
          onOpenCitation={handleOpenCitation}
        />
      )}

      {history.length > 0 && (
        <Card>
          <CardHeader
            title="Recent searches"
            description="Saved in this browser only."
            icon={<HistoryIcon className="h-[18px] w-[18px]" />}
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={handleClearHistory}
                disabled={searching}
              >
                Clear history
              </Button>
            }
          />
          <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
            {history.map((entry) => (
              <li key={entry.id} className="flex items-center gap-2 px-4 py-2 sm:px-5">
                <button
                  type="button"
                  onClick={() => handleHistorySelect(entry)}
                  disabled={searching}
                  className="group min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="sr-only">Search again for </span>
                  <span className="block truncate text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
                    {entry.query}
                  </span>
                  <span aria-hidden="true" className="mt-0.5 block truncate text-xs text-slate-500">
                    {describeHistoryEntry(entry)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveHistory(entry.id)}
                  disabled={searching}
                  aria-label={`Delete ${entry.query} from search history`}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {searching && (
        <Card className="p-5 sm:p-6" aria-hidden="true">
          <div className="space-y-4">
            <div className="ui-skeleton h-4 w-1/3" />
            {[0, 1, 2].map((item) => (
              <div key={item} className="space-y-2.5 border-t border-slate-100 pt-4">
                <div className="flex gap-2">
                  <div className="ui-skeleton h-6 w-6 rounded-full" />
                  <div className="ui-skeleton h-5 w-40" />
                  <div className="ui-skeleton h-5 w-16" />
                </div>
                <div className="ui-skeleton h-3 w-full" />
                <div className="ui-skeleton h-3 w-5/6" />
              </div>
            ))}
          </div>
        </Card>
      )}

      {!searching && !outcome && !feedback && (
        <Card className="p-5 sm:p-6">
          <div className="flex items-start gap-3.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500">
              <SearchIcon className="h-[18px] w-[18px]" />
            </div>
            <div className="text-sm leading-6 text-slate-600">
              <p className="font-semibold text-slate-900">How search works</p>
              <p className="mt-1">
                Type a question or some words. LocalRAG scores every saved chunk with BM25
                keywords and compares saved embeddings by cosine similarity. The two ranked
                lists are merged with RRF. Filter results by workspace, document, file type or
                date, or tick several documents to search them together. Sort results and use
                Load more to see more matches. LocalRAG builds an answer from the top chunks
                with clickable citations. Open a citation to see the cited passage in the
                document. Search history stays in this browser. Use Open document to read the
                matching text.
              </p>
            </div>
          </div>
        </Card>
      )}

      {!searching && outcome && (
        <Card>
          {outcome.matches.length > 0 ? (
            <>
              <div className="border-b border-slate-200 bg-slate-50/40 px-5 py-4 sm:px-6">
                <h2 className="text-base font-semibold tracking-[-0.01em] text-slate-900">
                  Results for “{outcome.query}”
                </h2>
                <p className="mt-1 text-[13px] leading-6 text-slate-500">
                  {filteredMatches.length === outcome.matches.length
                    ? `${outcome.matches.length} ${
                        outcome.matches.length === 1 ? 'chunk' : 'chunks'
                      }`
                    : `${filteredMatches.length} of ${outcome.matches.length} chunks match your filters`}{' '}
                  in {scopeLabel(outcome)}, {sortDescription}. Keyword search checked{' '}
                  {outcome.searchedChunkCount} saved{' '}
                  {outcome.searchedChunkCount === 1 ? 'chunk' : 'chunks'}. Meaning search
                  compared {outcome.embeddedChunkCount} from {outcome.embeddedDocumentCount}{' '}
                  {outcome.embeddedDocumentCount === 1 ? 'document' : 'documents'}.
                </p>
                {skippedNote && <p className="mt-1 text-xs text-amber-700">{skippedNote}</p>}
              </div>

              {filteredMatches.length === 0 ? (
                <EmptyState
                  icon={<SearchIcon className="h-5 w-5" />}
                  title="No results match your filters"
                  description={`${outcome.matches.length} matching ${
                    outcome.matches.length === 1 ? 'chunk was' : 'chunks were'
                  } found before the file type and date filters. Change the filters or reset them.`}
                  action={
                    <Button variant="secondary" onClick={resetFilters}>
                      Reset filters
                    </Button>
                  }
                />
              ) : (
                <>
                  <ol className="divide-y divide-slate-100">
                    {visible.items.map((match, index) => {
                      const segments = buildHighlightedSnippet(
                        match.chunk.text,
                        outcome.query,
                        SNIPPET_LENGTH,
                      );
                      return (
                        <li key={match.chunk.id} className="p-4 transition-colors hover:bg-slate-50/50 sm:p-5">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-semibold text-white shadow-sm">
                                  {index + 1}
                                </span>
                                <span
                                  className="max-w-[320px] truncate text-sm font-semibold text-slate-900"
                                  title={match.document.name}
                                >
                                  {match.document.name}
                                </span>
                                <Badge>{KIND_LABEL[match.document.kind]}</Badge>
                                <span className="text-xs text-slate-500">
                                  Page {match.chunk.page}
                                </span>
                              </div>
                              <p className="mt-1 text-xs text-slate-500">
                                {workspaceName(match.document.workspaceId)} · chunk{' '}
                                {match.chunk.index + 1}
                              </p>
                            </div>
                            <div className="flex max-w-full flex-wrap items-center gap-2">
                              <Badge tone={MODE_TONE[match.mode]}>
                                {matchModeLabel(match.mode)}
                              </Badge>
                              <Badge tone="indigo">{formatMatchScores(match)}</Badge>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setViewerTarget({ match })}
                                aria-label={`Open ${match.document.name}, page ${match.chunk.page}: Open document`}
                              >
                                Open document
                              </Button>
                            </div>
                          </div>
                          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-slate-600">
                            {segments.map((segment, segIndex) =>
                              segment.highlighted ? (
                                <mark
                                  key={segIndex}
                                  className="rounded bg-amber-200 px-0.5 font-medium text-amber-900"
                                >
                                  {segment.text}
                                </mark>
                              ) : (
                                <span key={segIndex}>{segment.text}</span>
                              ),
                            )}
                          </p>
                        </li>
                      );
                    })}
                  </ol>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/40 px-5 py-3.5 sm:px-6">
                    <p className="text-xs text-slate-500">
                      Showing {visible.shown} of {visible.total} matching{' '}
                      {visible.total === 1 ? 'chunk' : 'chunks'}.
                    </p>
                    {visible.hasMore && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setVisibleCount((prev) => nextVisibleCount(prev, visible.total))
                        }
                      >
                        Load {Math.min(PAGE_SIZE, visible.total - visible.shown)} more
                      </Button>
                    )}
                  </div>
                </>
              )}
            </>
          ) : outcome.scopeDocumentCount === 0 ? (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" />}
              title="No documents to search"
              description={
                outcome.documentId
                  ? 'The selected document is no longer available. Choose another filter.'
                  : outcome.documentIds.length > 0
                    ? 'The selected documents are no longer available. Choose other documents.'
                    : outcome.scope === 'all'
                    ? 'Add documents on the Documents page first.'
                    : 'This workspace has no documents yet. Add documents to it or search in all documents.'
              }
              action={
                <Link to="/documents" className={buttonStyles({ variant: 'secondary' })}>
                  Open Documents
                </Link>
              }
            />
          ) : outcome.searchedChunkCount === 0 ? (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" />}
              title="No text to search"
              description="The documents in this scope have no saved text yet. Open Documents and process the files again."
              action={
                <Link to="/documents" className={buttonStyles({ variant: 'secondary' })}>
                  Open Documents
                </Link>
              }
            />
          ) : outcome.embeddedDocumentCount === 0 ? (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" />}
              title="No keyword matches"
              description={`No chunk in ${scopeLabel(
                outcome,
              )} contains the query words. Meaning search needs embeddings: generate embeddings on the Documents page, then search again.`}
              action={
                <Link to="/documents" className={buttonStyles({ variant: 'secondary' })}>
                  Open Documents
                </Link>
              }
            />
          ) : (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" />}
              title="No relevant results"
              description={`No chunk in ${scopeLabel(
                outcome,
              )} matched by meaning or keywords. Try other words, fewer words, or a wider workspace.`}
            />
          )}
        </Card>
      )}

      <DocumentViewer
        match={viewerTarget?.match ?? null}
        query={outcome?.query ?? ''}
        highlightText={viewerTarget?.highlightText}
        onClose={() => setViewerTarget(null)}
      />
    </div>
  );
}
