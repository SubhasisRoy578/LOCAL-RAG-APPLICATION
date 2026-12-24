import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonStyles } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field, Input, Select } from '@/components/ui/FormControls';
import { Modal } from '@/components/ui/Modal';
import { Notice as NoticeBanner } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  DatabaseIcon,
  DocumentIcon,
  EyeIcon,
  InfoIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from '@/components/icons';
import { DocumentPreview } from '@/components/documents/DocumentPreview';
import { ProcessingStatus } from '@/components/documents/ProcessingStatus';
import { UploadZone } from '@/components/documents/UploadZone';
import { useApp } from '@/context/AppContext';
import {
  KIND_LABEL,
  MAX_FILE_SIZE,
  formatDate,
  formatFileSize,
  getFileKind,
  sanitizeFileName,
} from '@/lib/files';
import {
  DocumentProcessingError,
  ProcessingCancelledError,
  extractDocument,
  type ProcessingProgress,
} from '@/lib/extract';
import {
  getAllDocumentTexts,
  getDocumentContent,
  getStorageBreakdown,
  replaceDocumentContent,
  saveDocumentContent,
} from '@/lib/db';
import {
  embedChunksForDocument,
  embeddingClient,
  type DocumentEmbeddingSummary,
  type EmbeddingProgress,
} from '@/lib/embeddings';
import {
  getEmbeddingStatus,
  getProcessingStatus,
  documentNeedsEmbeddings,
} from '@/lib/documentStatus';
import {
  DOCUMENT_SORT_LABEL,
  DOCUMENT_SORT_OPTIONS,
  DOCUMENT_STATUS_FILTER_LABEL,
  DOCUMENT_STATUS_FILTER_OPTIONS,
  filterDocuments,
  sortDocuments,
  type DocumentSortOption,
  type DocumentStatusFilter,
} from '@/lib/documentBrowser';
import {
  duplicateReasonLabel,
  findDuplicateGroups,
  hashDocumentText,
  type DuplicateGroup,
} from '@/lib/duplicateDetection';
import {
  DocumentActionError,
  buildReprocessedContent,
  getSavedPages,
} from '@/lib/reprocess';
import {
  estimateBrowserStorage,
  formatStorageSize,
  getLocalStorageUsageBytes,
  hasEnoughStorageFor,
  type BrowserStorageEstimate,
  type StorageUsageBreakdown,
} from '@/lib/storageUsage';
import {
  LocalStorageError,
  MEMORY_ERROR_MESSAGE,
  describeStorageError,
  isMemoryError,
} from '@/lib/storageErrors';
import { yieldToMain } from '@/lib/scheduling';
import { recordAnalyticsEvent } from '@/lib/analytics';
import type { DocumentFile, FileKind, TextChunk } from '@/types';

interface QueuedFile {
  key: string;
  file: File;
  name: string;
  kind: FileKind;
  size: number;
  error?: string;
  /** True when the user can try the same file again after fixing the cause. */
  retryable?: boolean;
}

interface ProcessingState {
  phase: 'upload' | 'embed';
  current: number;
  total: number;
  name: string;
  stage: string;
  percent: number;
  cancelling: boolean;
}

interface Job {
  cancelled: boolean;
  controller: AbortController;
}

interface Notice {
  tone: 'success' | 'warning';
  text: string;
}

const KIND_TONE: Record<FileKind, 'red' | 'sky' | 'violet'> = {
  pdf: 'red',
  txt: 'sky',
  md: 'violet',
};

const KIND_ICON_CLASSES: Record<FileKind, string> = {
  pdf: 'border-red-200 bg-red-50 text-red-700',
  txt: 'border-sky-200 bg-sky-50 text-sky-700',
  md: 'border-violet-200 bg-violet-50 text-violet-700',
};

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function describeProgress(progress: ProcessingProgress): { fraction: number; stage: string } {
  switch (progress.stage) {
    case 'reading':
      return { fraction: 0.05, stage: 'Reading text' };
    case 'loading':
      return { fraction: 0.1, stage: 'Loading PDF' };
    case 'pages': {
      const page = progress.page ?? 1;
      const pageCount = Math.max(progress.pageCount ?? page, 1);
      return {
        fraction: 0.1 + 0.75 * (page / pageCount),
        stage: `Reading page ${page} of ${pageCount}`,
      };
    }
    case 'chunking':
      return {
        fraction: 0.88,
        stage: progress.chunksCreated
          ? `Splitting text into chunks: ${progress.chunksCreated} created`
          : 'Splitting text into chunks',
      };
  }
}

/** Map embedding progress to the part of the progress bar after saving. */
function describeEmbeddingProgress(progress: EmbeddingProgress): {
  fraction: number;
  stage: string;
} {
  switch (progress.stage) {
    case 'download':
      return {
        fraction: 0.05 + (progress.percent / 100) * 0.25,
        stage: progress.message,
      };
    case 'loading':
      return { fraction: 0.35, stage: progress.message };
    case 'embedding':
      return {
        fraction:
          progress.total > 0 ? 0.45 + 0.5 * (progress.done / progress.total) : 0.45,
        stage:
          progress.done > 0 && progress.total > 0
            ? `Creating embeddings: chunk ${progress.done} of ${progress.total}`
            : progress.message,
      };
    case 'retrying':
      return { fraction: 0.35, stage: progress.message };
  }
}

let queueCounter = 0;

export function DocumentsPage() {
  const {
    workspaces,
    documents,
    settings,
    addDocuments,
    removeDocument,
    removeDocuments,
    renameDocument,
    updateDocument,
  } = useApp();

  const [searchParams, setSearchParams] = useSearchParams();
  const initialWorkspaceId = useMemo(() => {
    const preferred = settings.defaultWorkspaceId;
    if (preferred && workspaces.some((workspace) => workspace.id === preferred)) {
      return preferred;
    }
    return workspaces[0]?.id ?? '';
  }, [settings.defaultWorkspaceId, workspaces]);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState(initialWorkspaceId);
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [processing, setProcessing] = useState<ProcessingState | null>(null);
  const [filterWorkspaceId, setFilterWorkspaceId] = useState(() => {
    const requested = searchParams.get('workspace');
    return requested && workspaces.some((workspace) => workspace.id === requested)
      ? requested
      : 'all';
  });
  const [filterKind, setFilterKind] = useState<'all' | FileKind>('all');
  const [filterStatus, setFilterStatus] = useState<DocumentStatusFilter>('all');
  const [nameQuery, setNameQuery] = useState('');
  const [sortOption, setSortOption] = useState<DocumentSortOption>('newest');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<DocumentFile | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DocumentFile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [reprocessTarget, setReprocessTarget] = useState<DocumentFile | null>(null);
  const [reprocessing, setReprocessing] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [contentHashes, setContentHashes] = useState<Map<string, string>>(() => new Map());
  const [storage, setStorage] = useState<StorageUsageBreakdown | null>(null);
  const [browserEstimate, setBrowserEstimate] = useState<BrowserStorageEstimate | null>(null);
  const [storageError, setStorageError] = useState(false);
  const jobRef = useRef<Job | null>(null);
  const hashCacheRef = useRef(new Map<string, { extractedAt: string; hash: string }>());

  const isProcessing = processing !== null;

  // Stop model work when the page closes.
  useEffect(() => {
    return () => {
      const job = jobRef.current;
      if (job) {
        job.cancelled = true;
        job.controller.abort();
      }
      embeddingClient.cancel();
    };
  }, []);

  // Fall back when the selected workspace is deleted.
  const activeWorkspaceId = workspaces.some((workspace) => workspace.id === selectedWorkspaceId)
    ? selectedWorkspaceId
    : initialWorkspaceId;

  // Fall back when the filtered workspace is deleted.
  const activeFilterId = workspaces.some((workspace) => workspace.id === filterWorkspaceId)
    ? filterWorkspaceId
    : 'all';

  // Keep the workspace filter in the URL so reloads and links stay in sync.
  useEffect(() => {
    const current = searchParams.get('workspace') ?? 'all';
    if (current === activeFilterId) return;
    const next = new URLSearchParams(searchParams);
    if (activeFilterId === 'all') next.delete('workspace');
    else next.set('workspace', activeFilterId);
    setSearchParams(next, { replace: true });
  }, [activeFilterId, searchParams, setSearchParams]);

  const hasWorkspaces = workspaces.length > 0;
  const validQueue = queue.filter((item) => !item.error);
  const invalidCount = queue.length - validQueue.length;

  const workspaceName = (id: string) =>
    workspaces.find((workspace) => workspace.id === id)?.name ?? 'Unknown workspace';

  // Keep the selection in sync when documents are deleted.
  useEffect(() => {
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => documents.some((doc) => doc.id === id)));
      return next.size === prev.size ? prev : next;
    });
  }, [documents]);

  // Hash saved text for duplicate detection. Cached hashes avoid re-reading
  // and hashing large documents again after every metadata change.
  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        const texts = await getAllDocumentTexts();
        if (!active) return;
        const hashes = new Map<string, string>();
        const previous = hashCacheRef.current;
        const nextCache = new Map<string, { extractedAt: string; hash: string }>();
        for (const text of texts) {
          if (!active) return;
          const cached = previous.get(text.documentId);
          const hash =
            cached && cached.extractedAt === text.extractedAt
              ? cached.hash
              : hashDocumentText(text);
          hashes.set(text.documentId, hash);
          nextCache.set(text.documentId, { extractedAt: text.extractedAt, hash });
          // Yield between documents so large saved texts do not freeze the page.
          await yieldToMain();
        }
        if (!active) return;
        hashCacheRef.current = nextCache;
        setContentHashes(hashes);
      } catch {
        if (active) setContentHashes(new Map());
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [documents]);

  const readStorage = async () => {
    const breakdown = await getStorageBreakdown();
    const metadataBytes = getLocalStorageUsageBytes();
    const usage: StorageUsageBreakdown = {
      ...breakdown,
      metadataBytes,
      totalBytes: breakdown.textBytes + breakdown.chunkBytes + breakdown.embeddingBytes + metadataBytes,
    };
    const estimate = await estimateBrowserStorage();
    return { usage, estimate };
  };

  // Measure storage after metadata changes have been saved. Skip while a job
  // runs so the page stays responsive, then measure once the job finishes.
  useEffect(() => {
    if (isProcessing) return;
    let active = true;
    const timer = window.setTimeout(() => {
      readStorage()
        .then(({ usage, estimate }) => {
          if (!active) return;
          setStorage(usage);
          setBrowserEstimate(estimate);
          setStorageError(false);
        })
        .catch(() => {
          if (active) setStorageError(true);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documents, workspaces, isProcessing]);

  const handleRefreshStorage = async () => {
    try {
      const { usage, estimate } = await readStorage();
      setStorage(usage);
      setBrowserEstimate(estimate);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  };

  const duplicateGroups = useMemo(
    () => findDuplicateGroups(documents, contentHashes),
    [documents, contentHashes],
  );

  const duplicateByDocument = useMemo(() => {
    const map = new Map<string, DuplicateGroup>();
    for (const group of duplicateGroups) {
      for (const id of group.documentIds) map.set(id, group);
    }
    return map;
  }, [duplicateGroups]);

  const listedDocuments = useMemo(
    () =>
      sortDocuments(
        filterDocuments(documents, {
          workspaceId: activeFilterId,
          kind: filterKind,
          status: filterStatus,
          query: nameQuery,
        }),
        sortOption,
      ),
    [documents, activeFilterId, filterKind, filterStatus, nameQuery, sortOption],
  );

  const missingEmbeddings = listedDocuments.filter(documentNeedsEmbeddings);
  const previewDocument = previewId
    ? documents.find((doc) => doc.id === previewId) ?? null
    : null;
  const selectedDocuments = documents.filter((doc) => selectedIds.has(doc.id));
  const selectedEmbeddable = selectedDocuments.filter(
    (doc) => typeof doc.chunkCount === 'number' && doc.chunkCount > 0,
  );
  const selectedNeedEmbeddings = selectedEmbeddable.filter(documentNeedsEmbeddings);
  const bulkEmbedTargets =
    selectedNeedEmbeddings.length > 0 ? selectedNeedEmbeddings : selectedEmbeddable;
  const allVisibleSelected =
    listedDocuments.length > 0 &&
    listedDocuments.every((doc) => selectedIds.has(doc.id));
  const hasActiveFilters =
    activeFilterId !== 'all' ||
    filterKind !== 'all' ||
    filterStatus !== 'all' ||
    nameQuery.trim() !== '';

  const clearFilters = () => {
    setFilterWorkspaceId('all');
    setFilterKind('all');
    setFilterStatus('all');
    setNameQuery('');
  };

  const toggleVisibleSelection = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const doc of listedDocuments) {
        if (checked) next.add(doc.id);
        else next.delete(doc.id);
      }
      return next;
    });
  };

  const selectGroup = (group: DuplicateGroup) => {
    setSelectedIds((prev) => new Set([...prev, ...group.documentIds]));
  };

  const selectAllDuplicateGroups = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const group of duplicateGroups) {
        for (const id of group.documentIds) next.add(id);
      }
      return next;
    });
  };

  const handleFiles = (files: File[]) => {
    setNotice(null);
    if (!activeWorkspaceId || isProcessing) return;

    setQueue((prev) => {
      const knownNames = new Set<string>([
        ...prev
          .filter((item) => !item.error)
          .map((item) => `${item.name}:${item.size}`),
        ...documents
          .filter((doc) => doc.workspaceId === activeWorkspaceId)
          .map((doc) => `${doc.name}:${doc.size}`),
      ]);

      const next: QueuedFile[] = [];
      for (const file of files) {
        queueCounter += 1;
        const safeName = sanitizeFileName(file.name);
        const kind = getFileKind({ name: safeName });
        const signature = `${safeName}:${file.size}`;
        let error: string | undefined;

        if (!kind) {
          error = 'Unsupported file type. Use PDF, TXT or Markdown.';
        } else if (file.size === 0) {
          error = 'This file is empty.';
        } else if (file.size > MAX_FILE_SIZE) {
          error = 'File is larger than 25 MB.';
        } else if (knownNames.has(signature)) {
          error = 'This file is already listed in the selected workspace.';
        }

        if (!error) knownNames.add(signature);
        next.push({
          key: `queued-${queueCounter}`,
          file,
          name: safeName,
          kind: kind ?? 'txt',
          size: file.size,
          error,
        });
      }
      return [...prev, ...next].slice(0, 100);
    });
  };

  const handleCancel = () => {
    const job = jobRef.current;
    if (!job || job.cancelled) return;
    job.cancelled = true;
    job.controller.abort();
    embeddingClient.cancel();
    setProcessing((prev) =>
      prev ? { ...prev, cancelling: true, stage: 'Cancelling…' } : prev,
    );
  };

  const markEmbedded = (
    documentId: string,
    result: DocumentEmbeddingSummary,
    count: number,
  ) => {
    const patch: Partial<Omit<DocumentFile, 'id'>> = {
      embeddingStatus: 'ready',
      embeddingError: undefined,
      embeddingModel: result.model,
      embeddingDimensions: result.dimensions,
      embeddedChunkCount: count,
    };
    // Keep the old backend label when the worker was not needed.
    if (result.backend) patch.embeddingBackend = result.backend;
    updateDocument(documentId, patch);
  };

  const handleAdd = async () => {
    if (isProcessing || validQueue.length === 0 || !activeWorkspaceId) return;

    const workspaceId = activeWorkspaceId;
    const filesToProcess = validQueue;
    const total = filesToProcess.length;
    let addedCount = 0;
    let notEmbeddedCount = 0;
    let embeddingFailedCount = 0;
    let partialCount = 0;
    let partialSaved = 0;
    let partialTotal = 0;
    let failedCount = 0;
    let cancelled = false;

    setNotice(null);
    const job: Job = { cancelled: false, controller: new AbortController() };
    jobRef.current = job;

    for (let i = 0; i < total; i += 1) {
      if (job.cancelled) {
        cancelled = true;
        break;
      }
      const item = filesToProcess[i];
      let processingSaved = false;
      const fileStartedAt = performance.now();
      let lastUiAt = -1000;
      const update = (fraction: number, stage: string, force = false) => {
        if (job.cancelled) return;
        const now = performance.now();
        // Limit UI updates so fast progress events do not slow down the work.
        if (!force && now - lastUiAt < 80) return;
        lastUiAt = now;
        setProcessing({
          phase: 'upload',
          current: i + 1,
          total,
          name: item.name,
          stage,
          percent: clampPercent(((i + fraction) / total) * 100),
          cancelling: false,
        });
      };

      update(0.02, 'Starting', true);
      try {
        // Stop before reading when the browser reports too little free space.
        const need = Math.max(512 * 1024, Math.round(item.size * 1.3));
        if (!(await hasEnoughStorageFor(need))) {
          throw new DocumentProcessingError(
            'This browser does not have enough free storage for this file. Delete some documents or free space, then try again.',
          );
        }
        if (job.cancelled) {
          cancelled = true;
          break;
        }
        const extracted = await extractDocument(
          item.file,
          item.kind,
          (progress) => {
            const mapped = describeProgress(progress);
            update(0.02 + mapped.fraction * 0.36, mapped.stage);
          },
          job.controller.signal,
        );

        update(0.4, 'Saving text and chunks', true);
        const [doc] = addDocuments([
          {
            name: item.name,
            kind: item.kind,
            size: item.size,
            workspaceId,
            status: 'ready',
            pageCount: extracted.pageCount,
            chunkCount: extracted.chunks.length,
            charCount: extracted.charCount,
          },
        ]);

        const chunks: TextChunk[] = extracted.chunks.map((chunk) => ({
          id: `${doc.id}:${chunk.index}`,
          documentId: doc.id,
          documentName: doc.name,
          page: chunk.page,
          index: chunk.index,
          start: chunk.start,
          end: chunk.end,
          text: chunk.text,
        }));

        try {
          await saveDocumentContent(
            {
              documentId: doc.id,
              documentName: doc.name,
              text: extracted.text,
              pages: extracted.pages,
              extractedAt: doc.addedAt,
            },
            chunks,
          );
        } catch (error) {
          removeDocument(doc.id);
          throw new DocumentProcessingError(
            describeStorageError(
              error,
              'The extracted text could not be saved in this browser. Browser storage may be full.',
            ),
          );
        }

        processingSaved = true;
        recordAnalyticsEvent({
          type: 'document-process',
          ok: true,
          chunks: chunks.length,
          kind: item.kind,
          durationMs: Math.max(0, Math.round(performance.now() - fileStartedAt)),
        });

        setQueue((prev) => prev.filter((entry) => entry.key !== item.key));

        if (job.cancelled) {
          cancelled = true;
          notEmbeddedCount += 1;
          break;
        }

        update(0.42, 'Loading the embedding model', true);
        const embedStartedAt = performance.now();
        const outcome = await embedChunksForDocument(doc.id, chunks, {
          signal: job.controller.signal,
          onProgress: (progress) => {
            const mapped = describeEmbeddingProgress(progress);
            update(0.42 + mapped.fraction * 0.56, mapped.stage);
          },
        });
        if (outcome.ok) {
          recordAnalyticsEvent({
            type: 'embedding',
            ok: true,
            chunks: outcome.embeddedCount,
            durationMs: Math.max(0, Math.round(performance.now() - embedStartedAt)),
          });
        } else if (!outcome.cancelled) {
          recordAnalyticsEvent({
            type: 'embedding',
            ok: false,
            chunks: outcome.savedCount,
            durationMs: Math.max(0, Math.round(performance.now() - embedStartedAt)),
          });
        }

        if (outcome.ok) {
          markEmbedded(doc.id, outcome.result, outcome.count);
          addedCount += 1;
        } else if (outcome.cancelled) {
          cancelled = true;
          if (outcome.savedCount > 0) {
            updateDocument(doc.id, { embeddedChunkCount: outcome.savedCount });
            partialCount += 1;
            partialSaved = outcome.savedCount;
            partialTotal = chunks.length;
          } else {
            notEmbeddedCount += 1;
          }
          break;
        } else {
          updateDocument(doc.id, {
            embeddingStatus: 'error',
            embeddingError: outcome.message,
            embeddedChunkCount: outcome.savedCount > 0 ? outcome.savedCount : undefined,
          });
          embeddingFailedCount += 1;
        }
      } catch (error) {
        if (error instanceof ProcessingCancelledError) {
          cancelled = true;
          break;
        }
        failedCount += 1;
        if (!processingSaved) {
          recordAnalyticsEvent({
            type: 'document-process',
            ok: false,
            chunks: 0,
            kind: item.kind,
            durationMs: Math.max(0, Math.round(performance.now() - fileStartedAt)),
          });
        }
        let message: string;
        if (isMemoryError(error)) {
          message = MEMORY_ERROR_MESSAGE;
        } else if (error instanceof DocumentProcessingError) {
          message = error.message;
        } else if (error instanceof LocalStorageError) {
          message = error.message;
        } else {
          message = 'This file could not be processed. It may be damaged.';
        }
        setQueue((prev) =>
          prev.map((entry) =>
            entry.key === item.key ? { ...entry, error: message, retryable: true } : entry,
          ),
        );
      }
    }

    if (jobRef.current === job) jobRef.current = null;
    setProcessing(null);

    const parts: string[] = [];
    if (addedCount > 0) {
      parts.push(
        `${countLabel(addedCount, 'document', 'documents')} processed with embeddings and saved in ${workspaceName(workspaceId)}.`,
      );
    }
    if (partialCount > 0) {
      parts.push(
        `${countLabel(partialCount, 'document was', 'documents were')} saved with ${partialSaved} of ${partialTotal} embeddings. Use Resume in the documents table to continue.`,
      );
    }
    if (notEmbeddedCount > 0) {
      parts.push(
        `${countLabel(notEmbeddedCount, 'document was', 'documents were')} saved without embeddings. You can create them later in the documents table.`,
      );
    }
    if (embeddingFailedCount > 0) {
      parts.push(
        `${countLabel(embeddingFailedCount, 'document was', 'documents were')} saved, but creating embeddings failed. Use Retry in the documents table.`,
      );
    }
    if (failedCount > 0) {
      parts.push(
        `${countLabel(failedCount, 'file', 'files')} failed. See the errors above.`,
      );
    }

    if (cancelled) {
      setNotice({
        tone: 'warning',
        text:
          parts.length > 0
            ? `Processing was cancelled. ${parts.join(' ')}`
            : 'Processing was cancelled. No documents were added.',
      });
    } else if (failedCount === 0 && notEmbeddedCount === 0 && embeddingFailedCount === 0) {
      setNotice({
        tone: 'success',
        text: `${countLabel(addedCount, 'document', 'documents')} processed and saved in ${workspaceName(workspaceId)}.`,
      });
    } else if (addedCount === 0 && notEmbeddedCount === 0 && embeddingFailedCount === 0) {
      setNotice({
        tone: 'warning',
        text: `No documents were added. ${failedCount} ${failedCount === 1 ? 'file has' : 'files have'} an error. See the list above.`,
      });
    } else {
      setNotice({ tone: 'warning', text: parts.join(' ') });
    }
  };

  const handleEmbedDocuments = async (targets: DocumentFile[]) => {
    if (isProcessing || targets.length === 0) return;

    const total = targets.length;
    let readyCount = 0;
    let failedCount = 0;
    let cancelled = false;
    let reusedCount = 0;
    let partialSaved = 0;
    let partialTotal = 0;
    let partialName = '';

    setNotice(null);
    const job: Job = { cancelled: false, controller: new AbortController() };
    jobRef.current = job;

    for (let i = 0; i < total; i += 1) {
      if (job.cancelled) {
        cancelled = true;
        break;
      }
      const doc = targets[i];
      let lastUiAt = -1000;
      const update = (fraction: number, stage: string, force = false) => {
        if (job.cancelled) return;
        const now = performance.now();
        if (!force && now - lastUiAt < 80) return;
        lastUiAt = now;
        setProcessing({
          phase: 'embed',
          current: i + 1,
          total,
          name: doc.name,
          stage,
          percent: clampPercent(((i + fraction) / total) * 100),
          cancelling: false,
        });
      };

      update(0.01, 'Reading saved chunks', true);
      try {
        const { chunks } = await getDocumentContent(doc.id);
        if (job.cancelled) {
          cancelled = true;
          break;
        }
        if (chunks.length === 0) {
          updateDocument(doc.id, {
            embeddingStatus: 'error',
            embeddingError: 'No saved chunks were found. Process this file again.',
          });
          failedCount += 1;
          continue;
        }

        // One vector is about 1.5 KB plus record data. Check free space first.
        if (!(await hasEnoughStorageFor(chunks.length * 1700))) {
          updateDocument(doc.id, {
            embeddingStatus: 'error',
            embeddingError:
              'This browser does not have enough free storage for these embeddings. Delete some documents or free space, then retry.',
          });
          failedCount += 1;
          continue;
        }
        if (job.cancelled) {
          cancelled = true;
          break;
        }

        // Reuse saved embeddings for retries and partial work. A full
        // "Re-embed" action asks for new embeddings.
        const reuseExisting = !(
          doc.embeddingStatus === 'ready' &&
          (doc.embeddedChunkCount ?? 0) >= chunks.length
        );
        const embedStartedAt = performance.now();
        const outcome = await embedChunksForDocument(doc.id, chunks, {
          signal: job.controller.signal,
          reuseExisting,
          onProgress: (progress) => {
            const mapped = describeEmbeddingProgress(progress);
            update(0.04 + mapped.fraction * 0.94, mapped.stage);
          },
        });
        if (outcome.ok) {
          recordAnalyticsEvent({
            type: 'embedding',
            ok: true,
            chunks: outcome.embeddedCount,
            durationMs: Math.max(0, Math.round(performance.now() - embedStartedAt)),
          });
        } else if (!outcome.cancelled) {
          recordAnalyticsEvent({
            type: 'embedding',
            ok: false,
            chunks: outcome.savedCount,
            durationMs: Math.max(0, Math.round(performance.now() - embedStartedAt)),
          });
        }

        if (outcome.ok) {
          markEmbedded(doc.id, outcome.result, outcome.count);
          readyCount += 1;
          reusedCount += outcome.reusedCount;
        } else if (outcome.cancelled) {
          cancelled = true;
          if (outcome.savedCount > 0) {
            updateDocument(doc.id, { embeddedChunkCount: outcome.savedCount });
            partialSaved = outcome.savedCount;
            partialTotal = chunks.length;
            partialName = doc.name;
          }
          break;
        } else {
          updateDocument(doc.id, {
            embeddingStatus: 'error',
            embeddingError: outcome.message,
            embeddedChunkCount: outcome.savedCount > 0 ? outcome.savedCount : undefined,
          });
          failedCount += 1;
        }
      } catch (error) {
        if (job.cancelled) {
          cancelled = true;
          break;
        }
        updateDocument(doc.id, {
          embeddingStatus: 'error',
          embeddingError: isMemoryError(error)
            ? MEMORY_ERROR_MESSAGE
            : error instanceof LocalStorageError
              ? error.message
              : 'The saved chunks could not be read from this browser. Try again.',
        });
        failedCount += 1;
      }
    }

    if (jobRef.current === job) jobRef.current = null;
    setProcessing(null);

    const parts: string[] = [];
    const reusedNote =
      reusedCount > 0
        ? ` Reused ${reusedCount} saved ${reusedCount === 1 ? 'embedding' : 'embeddings'}.`
        : '';
    if (readyCount > 0) {
      parts.push(
        `Embeddings created for ${countLabel(readyCount, 'document', 'documents')}.${reusedNote}`,
      );
    }
    if (partialTotal > 0) {
      parts.push(
        `Saved ${partialSaved} of ${partialTotal} embeddings for ${partialName}. Use Resume in the table to continue.`,
      );
    }
    if (failedCount > 0) {
      parts.push(
        `Creating embeddings failed for ${countLabel(failedCount, 'document', 'documents')}. Use Retry in the table.`,
      );
    }
    if (cancelled) {
      setNotice({
        tone: 'warning',
        text:
          parts.length > 0
            ? `Creating embeddings was cancelled. ${parts.join(' ')}`
            : 'Creating embeddings was cancelled.',
      });
    } else if (failedCount === 0) {
      setNotice({
        tone: 'success',
        text: `Embeddings created and saved for ${countLabel(readyCount, 'document', 'documents')}.${reusedNote}`,
      });
    } else {
      setNotice({ tone: 'warning', text: parts.join(' ') });
    }
  };

  const handleWorkspaceChange = (workspaceId: string) => {
    if (isProcessing) return;
    setSelectedWorkspaceId(workspaceId);
    setQueue([]);
    setNotice(null);
  };

  const openRename = (doc: DocumentFile) => {
    setRenameTarget(doc);
    setRenameValue(doc.name);
    setRenameError('');
  };

  const handleRenameSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!renameTarget || renameSaving) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError('Enter a document name.');
      return;
    }
    setRenameSaving(true);
    setRenameError('');
    try {
      await renameDocument(renameTarget.id, trimmed);
      setRenameTarget(null);
      setNotice({
        tone: 'success',
        text: `Renamed document to ${trimmed}.`,
      });
    } catch (error) {
      setRenameError(
        error instanceof Error
          ? error.message
          : 'The document could not be renamed in this browser.',
      );
    } finally {
      setRenameSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteBusy) return;
    const target = deleteTarget;
    setDeleteBusy(true);
    try {
      const { failedIds } = await removeDocuments([target.id]);
      setDeleteTarget(null);
      if (failedIds.length > 0) {
        setNotice({
          tone: 'warning',
          text: `Stored data for ${target.name} could not be deleted from this browser. The document stays in the list so you can try again.`,
        });
      } else {
        setNotice({
          tone: 'success',
          text: `Deleted ${target.name} and its saved text, chunks and embeddings.`,
        });
      }
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (bulkDeleting) return;
    const ids = [...selectedIds];
    if (ids.length === 0) {
      setBulkDeleteOpen(false);
      return;
    }
    setBulkDeleting(true);
    try {
      const { failedIds } = await removeDocuments(ids);
      setSelectedIds(new Set(failedIds));
      setBulkDeleteOpen(false);
      if (failedIds.length > 0) {
        setNotice({
          tone: 'warning',
          text: `Deleted ${ids.length - failedIds.length} of ${countLabel(ids.length, 'document', 'documents')}. Stored data for ${countLabel(failedIds.length, 'document', 'documents')} could not be cleared, so those documents stay in the list. Try again.`,
        });
      } else {
        setNotice({
          tone: 'success',
          text: `Deleted ${countLabel(ids.length, 'document', 'documents')} and their saved text, chunks and embeddings.`,
        });
      }
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleReprocess = async () => {
    if (!reprocessTarget || reprocessing || isProcessing) return;
    const target = reprocessTarget;
    setReprocessing(true);
    setNotice(null);
    try {
      const { text, chunks } = await getDocumentContent(target.id);
      const pages = getSavedPages(text, chunks);
      const result = buildReprocessedContent(target, pages);
      await replaceDocumentContent(result.text, result.chunks);
      updateDocument(target.id, result.patch);
      setReprocessTarget(null);
      setNotice({
        tone: 'success',
        text: `Reprocessed ${target.name}: ${countLabel(result.chunks.length, 'chunk', 'chunks')} saved from the extracted text. Old embeddings were cleared. Use Embed to create new embeddings.`,
      });
    } catch (error) {
      setReprocessTarget(null);
      setNotice({
        tone: 'warning',
        text:
          error instanceof DocumentActionError
            ? error.message
            : error instanceof LocalStorageError
              ? error.message
              : 'The document could not be reprocessed. Its saved text may be unavailable.',
      });
    } finally {
      setReprocessing(false);
    }
  };

  const storageItems = storage
    ? [
        {
          label: 'Saved text',
          bytes: storage.textBytes,
          detail: countLabel(storage.textCount, 'document', 'documents'),
        },
        {
          label: 'Chunks',
          bytes: storage.chunkBytes,
          detail: countLabel(storage.chunkCount, 'chunk', 'chunks'),
        },
        {
          label: 'Embeddings',
          bytes: storage.embeddingBytes,
          detail: countLabel(storage.embeddingCount, 'vector', 'vectors'),
        },
        {
          label: 'Metadata',
          bytes: storage.metadataBytes,
          detail: 'Workspaces, document list and settings',
        },
      ]
    : [];

  const renderDocumentActions = (doc: DocumentFile) => {
    const embeddingInfo = getEmbeddingStatus(doc);
    const canManage = !isProcessing;
    const canEmbed = typeof doc.chunkCount === 'number' && doc.chunkCount > 0;
    const embedLabel =
      embeddingInfo.state === 'partial'
        ? 'Resume'
        : doc.embeddingStatus === 'ready'
          ? 'Re-embed'
          : doc.embeddingStatus === 'error'
            ? 'Retry'
            : doc.chunkCount
              ? 'Embed'
              : '';
    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        {canEmbed && embedLabel && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleEmbedDocuments([doc])}
            disabled={!canManage}
            aria-label={
              embeddingInfo.state === 'partial'
                ? `Resume embeddings for ${doc.name}`
                : doc.embeddingStatus === 'ready'
                  ? `Regenerate embeddings for ${doc.name}`
                  : doc.embeddingStatus === 'error'
                    ? `Retry embeddings for ${doc.name}`
                    : `Create embeddings for ${doc.name}`
            }
          >
            {embedLabel}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setPreviewId(doc.id)}
          aria-label={`Preview ${doc.name}`}
          title="Preview saved text"
          className="h-9 min-h-9 w-9 px-0 text-slate-500 hover:text-indigo-700"
        >
          <EyeIcon className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => openRename(doc)}
          disabled={!canManage}
          aria-label={`Rename ${doc.name}`}
          title="Rename document"
          className="h-9 min-h-9 w-9 px-0 text-slate-500 hover:text-indigo-700"
        >
          <PencilIcon className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setReprocessTarget(doc)}
          disabled={!canManage}
          aria-label={`Reprocess ${doc.name}`}
          title="Reprocess saved text"
          className="h-9 min-h-9 w-9 px-0 text-slate-500 hover:text-indigo-700"
        >
          <RefreshIcon className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setDeleteTarget(doc)}
          disabled={!canManage}
          aria-label={`Delete ${doc.name}`}
          title="Delete document"
          className="h-9 min-h-9 w-9 px-0 text-slate-500 hover:text-red-700"
        >
          <TrashIcon className="h-4 w-4" />
        </Button>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Documents"
        description="Add PDF, TXT and Markdown files to a workspace."
      />

      <div className="ui-info-panel flex items-start gap-3.5 p-4 sm:p-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
          <InfoIcon className="h-[18px] w-[18px]" />
        </div>
        <p className="text-[13px] leading-6 text-slate-600 sm:text-sm">
          Files are processed in this browser only. LocalRAG extracts the text, splits it into
          chunks, and creates embeddings with the all-MiniLM-L6-v2 model on your device. The first
          use downloads the model once. Document text is never sent to a server.
        </p>
      </div>

      {/* Upload */}
      <Card className="overflow-hidden">
        <CardHeader
          title="Upload documents"
          description="Choose a workspace, add files to the list, then process them."
          icon={<UploadIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-5 p-5 sm:p-6">
          {!hasWorkspaces ? (
            <EmptyState
              icon={<DocumentIcon className="h-5 w-5" />}
              title="Create a workspace first"
              description="Documents belong to a workspace. Create one to start adding files."
              action={
                <Link to="/workspaces" className={buttonStyles({ variant: 'secondary' })}>
                  Go to Workspaces
                </Link>
              }
            />
          ) : (
            <>
              <div className="max-w-sm">
                <Field label="Workspace" htmlFor="upload-workspace">
                  <Select
                    id="upload-workspace"
                    value={activeWorkspaceId}
                    disabled={isProcessing}
                    onChange={(event) => handleWorkspaceChange(event.target.value)}
                  >
                    {workspaces.map((workspace) => (
                      <option key={workspace.id} value={workspace.id}>
                        {workspace.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              <UploadZone
                onFiles={handleFiles}
                disabled={!activeWorkspaceId || isProcessing}
              />

              {processing && processing.phase === 'upload' && (
                <ProcessingStatus
                  title={
                    <>
                      Processing {processing.current} of {processing.total}:{' '}
                      <span className="font-normal">{processing.name}</span>
                    </>
                  }
                  stage={processing.stage}
                  percent={processing.percent}
                  cancelling={processing.cancelling}
                  onCancel={handleCancel}
                />
              )}

              {queue.length > 0 && (
                <div>
                  <div className="mb-2.5 flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
                      Files to add ({queue.length})
                    </h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setQueue([]);
                        setNotice(null);
                      }}
                      disabled={isProcessing}
                    >
                      Clear list
                    </Button>
                  </div>
                  <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
                    {queue.map((item) => (
                      <li
                        key={item.key}
                        className={`flex items-center gap-3 px-3.5 py-3 ${
                          item.error ? 'bg-red-50/60' : 'bg-[var(--surface)]'
                        }`}
                      >
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                            item.error
                              ? 'border-red-200 bg-red-50 text-red-700'
                              : KIND_ICON_CLASSES[item.kind]
                          }`}
                        >
                          <DocumentIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate text-sm font-semibold text-slate-900"
                            title={item.name}
                          >
                            {item.name}
                          </p>
                          <p
                            role={item.error ? 'alert' : undefined}
                            className={`text-xs ${item.error ? 'text-red-700' : 'text-slate-500'}`}
                          >
                            {item.error ?? `${KIND_LABEL[item.kind]} · ${formatFileSize(item.size)}`}
                          </p>
                        </div>
                        {item.error && item.retryable && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={isProcessing}
                            aria-label={`Retry ${item.name}`}
                            onClick={() =>
                              setQueue((prev) =>
                                prev.map((entry) =>
                                  entry.key === item.key
                                    ? { ...entry, error: undefined, retryable: false }
                                    : entry,
                                ),
                              )
                            }
                          >
                            Retry
                          </Button>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${item.name} from the list`}
                          disabled={isProcessing}
                          onClick={() =>
                            setQueue((prev) => prev.filter((entry) => entry.key !== item.key))
                          }
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>

                  {invalidCount > 0 && (
                    <p className="mt-2 text-xs text-slate-500">
                      {invalidCount} {invalidCount === 1 ? 'file has' : 'files have'} a problem and
                      will be skipped.
                    </p>
                  )}

                  <div className="mt-4 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
                    <Button
                      variant="secondary"
                      onClick={() => setQueue((prev) => prev.filter((item) => !item.error))}
                      disabled={invalidCount === 0 || isProcessing}
                    >
                      Remove invalid files
                    </Button>
                    <Button
                      onClick={() => void handleAdd()}
                      disabled={validQueue.length === 0 || isProcessing}
                    >
                      <UploadIcon className="h-4 w-4" />
                      {isProcessing
                        ? 'Processing…'
                        : `Process ${validQueue.length} ${validQueue.length === 1 ? 'document' : 'documents'}`}
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      {notice && (
        <NoticeBanner tone={notice.tone === 'success' ? 'success' : 'warning'}>
          {notice.text}
        </NoticeBanner>
      )}

      {/* Document list */}
      <Card className="overflow-hidden">
        <CardHeader
          title="All documents"
          description={`${listedDocuments.length} of ${documents.length} ${
            documents.length === 1 ? 'document' : 'documents'
          } shown`}
          icon={<DocumentIcon className="h-[18px] w-[18px]" />}
          action={
            hasWorkspaces && missingEmbeddings.length > 0 ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleEmbedDocuments(missingEmbeddings)}
                disabled={isProcessing}
              >
                Generate embeddings ({missingEmbeddings.length})
              </Button>
            ) : undefined
          }
        />

        <div className="grid gap-3 border-b border-slate-100 bg-slate-50/40 p-4 sm:grid-cols-2 sm:px-6 sm:py-5 min-[1380px]:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_minmax(0,1fr)_auto]">
          <div className="relative sm:col-span-2 min-[1380px]:col-span-1">
            <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <Input
              aria-label="Search document names"
              value={nameQuery}
              onChange={(event) => setNameQuery(event.target.value)}
              placeholder="Search document names"
              className="pl-10"
            />
          </div>
          <div>
            <label htmlFor="filter-workspace" className="sr-only">
              Filter by workspace
            </label>
            <Select
              id="filter-workspace"
              value={activeFilterId}
              onChange={(event) => setFilterWorkspaceId(event.target.value)}
            >
              <option value="all">All workspaces</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="filter-kind" className="sr-only">
              Filter by file type
            </label>
            <Select
              id="filter-kind"
              value={filterKind}
              onChange={(event) => setFilterKind(event.target.value as 'all' | FileKind)}
            >
              <option value="all">All file types</option>
              <option value="pdf">PDF</option>
              <option value="txt">TXT</option>
              <option value="md">Markdown</option>
            </Select>
          </div>
          <div>
            <label htmlFor="filter-status" className="sr-only">
              Filter by status
            </label>
            <Select
              id="filter-status"
              value={filterStatus}
              onChange={(event) =>
                setFilterStatus(event.target.value as DocumentStatusFilter)
              }
            >
              {DOCUMENT_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {DOCUMENT_STATUS_FILTER_LABEL[option]}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="sort-documents" className="sr-only">
              Sort documents
            </label>
            <Select
              id="sort-documents"
              value={sortOption}
              onChange={(event) =>
                setSortOption(event.target.value as DocumentSortOption)
              }
            >
              {DOCUMENT_SORT_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {DOCUMENT_SORT_LABEL[option]}
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="ghost"
            onClick={clearFilters}
            disabled={!hasActiveFilters}
            className="justify-self-start min-[1380px]:justify-self-auto"
          >
            Clear filters
          </Button>
        </div>

        {processing && processing.phase === 'embed' && (
          <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
            <ProcessingStatus
              title={
                <>
                  Creating embeddings {processing.current} of {processing.total}:{' '}
                  <span className="font-normal">{processing.name}</span>
                </>
              }
              stage={processing.stage}
              percent={processing.percent}
              cancelling={processing.cancelling}
              onCancel={handleCancel}
            />
          </div>
        )}

        {duplicateGroups.length > 0 && (
          <div className="border-b border-amber-200 bg-amber-50/60 px-4 py-4 sm:px-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
                  Possible duplicates ({duplicateGroups.length}{' '}
                  {duplicateGroups.length === 1 ? 'group' : 'groups'})
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  These files have the same name, type and size, or the same saved text. Review
                  them before you delete anything.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={selectAllDuplicateGroups}
                disabled={isProcessing}
              >
                Select all groups
              </Button>
            </div>
            <ul className="mt-3 space-y-2">
              {duplicateGroups.map((group) => {
                const names = group.documentIds
                  .map((id) => documents.find((doc) => doc.id === id)?.name ?? 'Unknown document')
                  .join(' · ');
                return (
                  <li
                    key={group.key}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-[var(--surface)]/70 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-slate-800" title={names}>
                        {names}
                      </p>
                      <p className="text-xs text-slate-500">
                        {duplicateReasonLabel(group.reason)} · {group.documentIds.length} documents
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => selectGroup(group)}
                      disabled={isProcessing}
                      aria-label={`Select duplicate group: ${names}`}
                    >
                      Select group
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {selectedIds.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-indigo-200 bg-indigo-50/70 px-4 py-3 sm:px-6">
            <p className="text-sm font-semibold text-indigo-800">
              {countLabel(selectedIds.size, 'document', 'documents')} selected
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleEmbedDocuments(bulkEmbedTargets)}
                disabled={isProcessing || bulkEmbedTargets.length === 0}
              >
                {selectedNeedEmbeddings.length > 0
                  ? `Create embeddings (${bulkEmbedTargets.length})`
                  : `Regenerate embeddings (${bulkEmbedTargets.length})`}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setBulkDeleteOpen(true)}
                disabled={isProcessing}
              >
                <TrashIcon className="h-4 w-4" />
                Delete selected
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedIds(new Set())}
                disabled={isProcessing}
              >
                Clear selection
              </Button>
            </div>
          </div>
        )}

        {listedDocuments.length === 0 ? (
          documents.length === 0 ? (
            <EmptyState
              icon={<DocumentIcon className="h-5 w-5" />}
              title="No documents yet"
              description="Add PDF, TXT or Markdown files with the upload area above."
            />
          ) : (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" />}
              title="No documents match these filters"
              description="Change or clear the filters to see more documents."
              action={
                <Button variant="secondary" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          )
        ) : (
          <>
            <div className="grid gap-3 p-4 sm:p-5 md:grid-cols-2 md:gap-4 min-[1380px]:hidden">
              {listedDocuments.map((doc) => {
                const processingInfo = getProcessingStatus(doc);
                const embeddingInfo = getEmbeddingStatus(doc);
                const duplicateGroup = duplicateByDocument.get(doc.id);
                const selected = selectedIds.has(doc.id);
                return (
                  <article
                    key={doc.id}
                    className={`rounded-xl border p-4 transition-colors ${
                      selected
                        ? 'border-indigo-300 bg-indigo-50/40'
                        : 'border-slate-200 bg-[var(--surface)]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={(event) =>
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (event.target.checked) next.add(doc.id);
                            else next.delete(doc.id);
                            return next;
                          })
                        }
                        disabled={isProcessing}
                        aria-label={`Select ${doc.name}`}
                        className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:cursor-not-allowed"
                      />
                      <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${KIND_ICON_CLASSES[doc.kind]}`}
                      >
                        <DocumentIcon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => setPreviewId(doc.id)}
                          className="block w-full truncate text-left text-sm font-semibold text-slate-900 hover:text-indigo-700 hover:underline"
                          title={`Preview ${doc.name}`}
                        >
                          {doc.name}
                        </button>
                        <p className="mt-0.5 truncate text-xs text-slate-500">
                          {workspaceName(doc.workspaceId)} · {formatFileSize(doc.size)} ·{' '}
                          {formatDate(doc.addedAt)}
                        </p>
                      </div>
                      <Badge tone={KIND_TONE[doc.kind]}>{KIND_LABEL[doc.kind]}</Badge>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5 pl-7">
                      <Badge tone={processingInfo.tone}>{processingInfo.label}</Badge>
                      {embeddingInfo.state !== 'not-applicable' && (
                        <Badge tone={embeddingInfo.tone}>{embeddingInfo.label}</Badge>
                      )}
                      {duplicateGroup && <Badge tone="amber">Possible duplicate</Badge>}
                    </div>
                    <p className="mt-2 pl-7 text-xs leading-5 text-slate-500">
                      {processingInfo.detail}
                      {embeddingInfo.state !== 'not-applicable'
                        ? ` · ${embeddingInfo.detail}`
                        : ''}
                    </p>

                    <div className="mt-3 flex justify-end border-t border-slate-100 pt-2">
                      {renderDocumentActions(doc)}
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto min-[1380px]:block">
              <table className="w-full min-w-[1020px] text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-[0.1em] text-slate-500">
                <tr>
                  <th scope="col" className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={(event) => toggleVisibleSelection(event.target.checked)}
                      disabled={isProcessing}
                      aria-label="Select all visible documents"
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:cursor-not-allowed"
                    />
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Name
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Type
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Workspace
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Size
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Processing
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Embeddings
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Added
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {listedDocuments.map((doc) => {
                  const processingInfo = getProcessingStatus(doc);
                  const embeddingInfo = getEmbeddingStatus(doc);
                  const duplicateGroup = duplicateByDocument.get(doc.id);
                  const embeddingTitle = [
                    embeddingInfo.detail,
                    doc.embeddingModel ? `Model: ${doc.embeddingModel}` : null,
                    doc.embeddingBackend
                      ? `Backend: ${doc.embeddingBackend === 'webgpu' ? 'WebGPU' : 'WASM'}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <tr key={doc.id} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3.5 align-top">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(doc.id)}
                          onChange={(event) =>
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (event.target.checked) next.add(doc.id);
                              else next.delete(doc.id);
                              return next;
                            })
                          }
                          disabled={isProcessing}
                          aria-label={`Select ${doc.name}`}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:cursor-not-allowed"
                        />
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div className="flex items-start gap-2.5">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${KIND_ICON_CLASSES[doc.kind]}`}
                          >
                            <DocumentIcon className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => setPreviewId(doc.id)}
                              className="block max-w-[220px] truncate text-left font-semibold text-slate-900 hover:text-indigo-700 hover:underline"
                              title={`Preview ${doc.name}`}
                            >
                              {doc.name}
                            </button>
                            {duplicateGroup && (
                              <span
                                className="mt-1 inline-block"
                                title={`${duplicateReasonLabel(duplicateGroup.reason)} · group of ${duplicateGroup.documentIds.length} documents`}
                              >
                                <Badge tone="amber">Possible duplicate</Badge>
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <Badge tone={KIND_TONE[doc.kind]}>{KIND_LABEL[doc.kind]}</Badge>
                      </td>
                      <td className="px-4 py-3.5 align-top text-slate-600">
                        {workspaceName(doc.workspaceId)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-top text-slate-600">
                        {formatFileSize(doc.size)}
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <Badge tone={processingInfo.tone}>{processingInfo.label}</Badge>
                        <p
                          className={`mt-1 max-w-[180px] truncate text-xs ${
                            processingInfo.state === 'error'
                              ? 'text-red-700'
                              : 'text-slate-500'
                          }`}
                          title={processingInfo.detail}
                        >
                          {processingInfo.detail}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        {embeddingInfo.state === 'not-applicable' ? (
                          <span className="text-slate-500">—</span>
                        ) : (
                          <>
                            <Badge tone={embeddingInfo.tone}>{embeddingInfo.label}</Badge>
                            <p
                              className={`mt-1 max-w-[190px] truncate text-xs ${
                                embeddingInfo.state === 'error'
                                  ? 'text-red-700'
                                  : 'text-slate-500'
                              }`}
                              title={embeddingTitle}
                            >
                              {embeddingInfo.detail}
                            </p>
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-top text-slate-600">
                        {formatDate(doc.addedAt)}
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        {renderDocumentActions(doc)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      {/* Storage usage */}
      <Card>
        <CardHeader
          title="Storage usage"
          description="Measured from saved text, chunks, embeddings and metadata in this browser."
          icon={<DatabaseIcon className="h-[18px] w-[18px]" />}
          action={
            <Button variant="secondary" size="sm" onClick={() => void handleRefreshStorage()}>
              <RefreshIcon className="h-4 w-4" />
              Refresh
            </Button>
          }
        />
        {storageError && (
          <div className="p-5 pt-0 sm:px-6">
            <NoticeBanner tone="error">
              Storage usage could not be read from this browser.
            </NoticeBanner>
          </div>
        )}
        {storage ? (
          <>
            <div className="mx-5 mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-600 sm:mx-6">
              <span>Total LocalRAG data:</span>{' '}
              <span className="font-semibold text-slate-900">
                {formatStorageSize(storage.totalBytes)}
              </span>{' '}
              <span className="text-slate-300">·</span>{' '}
              <span>{countLabel(storage.chunkCount, 'chunk', 'chunks')}</span>
              <span className="text-slate-300">·</span>{' '}
              <span>{countLabel(storage.embeddingCount, 'embedding', 'embeddings')}</span>
            </div>
            <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2 sm:px-6 sm:pb-6 xl:grid-cols-4">
              {storageItems.map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-slate-200 bg-[var(--surface)] px-4 py-3.5"
                >
                  <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">
                    {item.label}
                  </p>
                  <p className="mt-1.5 text-lg font-semibold tracking-[-0.02em] text-slate-900">
                    {formatStorageSize(item.bytes)}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-slate-500" title={item.detail}>
                    {item.detail}
                  </p>
                </div>
              ))}
            </div>
            {browserEstimate?.supported &&
              browserEstimate.usageBytes !== null &&
              browserEstimate.quotaBytes !== null && (
                <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 sm:px-6">
                  Browser storage estimate: {formatStorageSize(browserEstimate.usageBytes)} used of{' '}
                  {formatStorageSize(browserEstimate.quotaBytes)} available. This estimate includes
                  browser overhead and sites on the same origin.
                </p>
              )}
            {browserEstimate && !browserEstimate.supported && (
              <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 sm:px-6">
                Browser storage estimate is not available in this browser.
              </p>
            )}
            <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 sm:px-6">
              Metadata is stored in localStorage under the localrag.* keys. Text, chunks and
              embeddings are stored in IndexedDB.
            </p>
          </>
        ) : !storageError ? (
          <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2 sm:px-6 sm:pb-6 xl:grid-cols-4" aria-hidden="true">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="rounded-xl border border-slate-200 p-4">
                <div className="ui-skeleton h-3 w-16" />
                <div className="ui-skeleton mt-3 h-5 w-20" />
                <div className="ui-skeleton mt-2 h-3 w-24" />
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      <DocumentPreview
        document={previewDocument}
        workspaceName={previewDocument ? workspaceName(previewDocument.workspaceId) : ''}
        onClose={() => setPreviewId(null)}
      />

      {/* Rename modal */}
      <Modal
        open={renameTarget !== null}
        title="Rename document"
        description={
          renameTarget
            ? `The new name is used in the list, search results and citations. The file type stays ${KIND_LABEL[renameTarget.kind]}.`
            : undefined
        }
        onClose={() => {
          if (!renameSaving) setRenameTarget(null);
        }}
      >
        <form onSubmit={handleRenameSubmit} className="space-y-4" noValidate>
          <Field label="Document name" htmlFor="rename-document-name" error={renameError}>
            <Input
              id="rename-document-name"
              value={renameValue}
              onChange={(event) => {
                setRenameValue(event.target.value);
                if (renameError) setRenameError('');
              }}
              maxLength={200}
              autoFocus
              aria-invalid={renameError ? true : undefined}
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <Button
              variant="secondary"
              onClick={() => setRenameTarget(null)}
              disabled={renameSaving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={renameSaving || !renameValue.trim()}>
              {renameSaving ? 'Saving…' : 'Save name'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete one modal */}
      <Modal
        open={deleteTarget !== null}
        title="Delete document?"
        description="This action cannot be undone."
        onClose={() => {
          if (!deleteBusy) setDeleteTarget(null);
        }}
      >
        <div className="rounded-xl border border-red-200 bg-red-50/70 p-3.5 text-sm leading-6 text-red-800">
          Delete <span className="font-semibold">{deleteTarget?.name}</span>? This removes its
          saved text, chunks and embeddings from this browser. Search results and answers will no
          longer use this document.
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={() => setDeleteTarget(null)}
            disabled={deleteBusy}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => void handleConfirmDelete()}
            disabled={deleteBusy}
          >
            {deleteBusy ? 'Deleting…' : 'Delete document'}
          </Button>
        </div>
      </Modal>

      {/* Bulk delete modal */}
      <Modal
        open={bulkDeleteOpen}
        title="Delete selected documents?"
        description="This action cannot be undone."
        onClose={() => {
          if (!bulkDeleting) setBulkDeleteOpen(false);
        }}
      >
        <div className="rounded-xl border border-red-200 bg-red-50/70 p-3.5 text-sm leading-6 text-red-800">
          Delete {countLabel(selectedIds.size, 'selected document', 'selected documents')}? This
          removes their saved text, chunks and embeddings from this browser.
        </div>
        {selectedDocuments.length > 0 && (
          <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            {selectedDocuments.slice(0, 8).map((doc) => (
              <li key={doc.id} className="truncate">
                {doc.name}
              </li>
            ))}
            {selectedDocuments.length > 8 && (
              <li className="text-slate-500">
                and {selectedDocuments.length - 8} more…
              </li>
            )}
          </ul>
        )}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={() => setBulkDeleteOpen(false)}
            disabled={bulkDeleting}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => void handleConfirmBulkDelete()}
            disabled={bulkDeleting}
          >
            {bulkDeleting
              ? 'Deleting…'
              : `Delete ${countLabel(selectedIds.size, 'document', 'documents')}`}
          </Button>
        </div>
      </Modal>

      {/* Reprocess modal */}
      <Modal
        open={reprocessTarget !== null}
        title="Reprocess document?"
        description="LocalRAG rebuilds the chunks from the saved extracted text."
        onClose={() => {
          if (!reprocessing) setReprocessTarget(null);
        }}
      >
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-sm leading-6 text-amber-900">
          Reprocess <span className="font-semibold">{reprocessTarget?.name}</span>? The saved
          extracted text is split into new chunks with the current settings. Old embeddings are
          removed. The original file is not stored, so PDF page layout and text extraction are not
          repeated. Use Embed after reprocessing to create new embeddings.
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={() => setReprocessTarget(null)}
            disabled={reprocessing}
          >
            Cancel
          </Button>
          <Button onClick={() => void handleReprocess()} disabled={reprocessing}>
            {reprocessing ? 'Reprocessing…' : 'Reprocess'}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
