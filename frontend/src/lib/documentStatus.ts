import type { DocumentFile } from '@/types';

export type DocumentStatusTone = 'slate' | 'indigo' | 'green' | 'amber' | 'red';

export interface DocumentStatusInfo {
  state: string;
  label: string;
  detail: string;
  tone: DocumentStatusTone;
}

/** Clear processing status for a document row and preview. */
export function getProcessingStatus(
  document: Pick<DocumentFile, 'status' | 'error' | 'pageCount' | 'chunkCount'>,
): DocumentStatusInfo {
  if (document.status === 'error' || document.error) {
    return {
      state: 'error',
      label: 'Processing error',
      detail: document.error || 'The file could not be processed.',
      tone: 'red',
    };
  }
  if (typeof document.chunkCount === 'number' && document.chunkCount > 0) {
    const pages = document.pageCount ?? 1;
    return {
      state: 'ready',
      label: 'Ready',
      detail: `${pages} ${pages === 1 ? 'page' : 'pages'} · ${document.chunkCount} ${
        document.chunkCount === 1 ? 'chunk' : 'chunks'
      }`,
      tone: 'green',
    };
  }
  if (document.status === 'ready') {
    return {
      state: 'empty',
      label: 'No text chunks',
      detail: 'No text chunks were saved for this document.',
      tone: 'amber',
    };
  }
  return {
    state: 'not-processed',
    label: 'Not processed',
    detail: 'Saved text is not available yet.',
    tone: 'slate',
  };
}

/** Clear embedding status for a document row and preview. */
export function getEmbeddingStatus(
  document: Pick<
    DocumentFile,
    | 'status'
    | 'error'
    | 'chunkCount'
    | 'embeddingStatus'
    | 'embeddingError'
    | 'embeddedChunkCount'
    | 'embeddingDimensions'
  >,
): DocumentStatusInfo {
  const processing = getProcessingStatus(document);
  if (processing.state !== 'ready') {
    return {
      state: 'not-applicable',
      label: '—',
      detail: 'Process the document first.',
      tone: 'slate',
    };
  }
  const chunks = document.chunkCount ?? 0;
  if (document.embeddingStatus === 'error' || document.embeddingError) {
    return {
      state: 'error',
      label: 'Embedding error',
      detail: document.embeddingError || 'Creating embeddings failed.',
      tone: 'red',
    };
  }
  if (document.embeddingStatus === 'ready') {
    const embedded = document.embeddedChunkCount ?? chunks;
    const dimensions = document.embeddingDimensions
      ? ` · ${document.embeddingDimensions} dims`
      : '';
    if (embedded < chunks) {
      return {
        state: 'partial',
        label: 'Partial embeddings',
        detail: `${embedded} of ${chunks} chunks embedded${dimensions}`,
        tone: 'amber',
      };
    }
    return {
      state: 'ready',
      label: 'Embedded',
      detail: `${embedded} ${embedded === 1 ? 'chunk' : 'chunks'}${dimensions}`,
      tone: 'green',
    };
  }
  const partiallyEmbedded = document.embeddedChunkCount ?? 0;
  if (partiallyEmbedded > 0 && partiallyEmbedded < chunks) {
    return {
      state: 'partial',
      label: 'Partial embeddings',
      detail: `${partiallyEmbedded} of ${chunks} chunks embedded. Resume to finish.`,
      tone: 'amber',
    };
  }
  return {
    state: 'missing',
    label: 'Not embedded',
    detail: 'Generate embeddings for meaning search.',
    tone: 'amber',
  };
}

export function documentNeedsEmbeddings(
  document: Pick<DocumentFile, 'chunkCount' | 'embeddingStatus'>,
): boolean {
  return typeof document.chunkCount === 'number' && document.chunkCount > 0 && document.embeddingStatus !== 'ready';
}
