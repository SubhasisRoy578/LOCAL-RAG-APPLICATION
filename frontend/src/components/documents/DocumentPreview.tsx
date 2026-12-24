import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ChevronLeftIcon, ChevronRightIcon, DocumentIcon } from '@/components/icons';
import { getDocumentContent } from '@/lib/db';
import { describeStorageError } from '@/lib/storageErrors';
import { getEmbeddingStatus, getProcessingStatus } from '@/lib/documentStatus';
import { KIND_LABEL, formatDate, formatFileSize } from '@/lib/files';
import { getSavedPages } from '@/lib/reprocess';
import type { DocumentFile } from '@/types';

interface DocumentPreviewProps {
  document: DocumentFile | null;
  workspaceName: string;
  onClose: () => void;
}

interface PreviewState {
  loading: boolean;
  error: string | null;
  pages: string[];
}

/** Preview saved extracted pages. The original uploaded file is not stored. */
export function DocumentPreview({ document, workspaceName, onClose }: DocumentPreviewProps) {
  const documentId = document?.id;
  const [state, setState] = useState<PreviewState>({ loading: false, error: null, pages: [] });
  const [pageIndex, setPageIndex] = useState(0);

  useEffect(() => {
    if (!documentId) {
      setState({ loading: false, error: null, pages: [] });
      return;
    }
    let active = true;
    setState({ loading: true, error: null, pages: [] });
    setPageIndex(0);

    getDocumentContent(documentId)
      .then(({ text, chunks }) => {
        if (!active) return;
        const pages = getSavedPages(text, chunks).map((page) => page.trimEnd());
        if (pages.length === 0 || pages.every((page) => page.trim().length === 0)) {
          setState({
            loading: false,
            error: 'No saved extracted text was found for this document.',
            pages: [],
          });
          return;
        }
        setState({ loading: false, error: null, pages });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          loading: false,
          error: describeStorageError(error, 'Saved text could not be read from this browser.'),
          pages: [],
        });
      });

    return () => {
      active = false;
    };
  }, [documentId]);

  if (!document) return null;

  const processing = getProcessingStatus(document);
  const embedding = getEmbeddingStatus(document);
  const pageCount = state.pages.length;
  const safeIndex = Math.min(pageIndex, Math.max(pageCount - 1, 0));
  const pageText = state.pages[safeIndex] ?? '';

  return (
    <Modal
      open
      size="xl"
      title={document.name}
      description={`${workspaceName} · ${KIND_LABEL[document.kind]} · ${formatFileSize(
        document.size,
      )} · Added ${formatDate(document.addedAt)}`}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={processing.tone}>{processing.label}</Badge>
            {embedding.state !== 'not-applicable' && (
              <Badge tone={embedding.tone}>{embedding.label}</Badge>
            )}
            <span className="text-xs leading-5 text-slate-500">
              {processing.detail}
              {embedding.state !== 'not-applicable' ? ` · ${embedding.detail}` : ''}
            </span>
          </div>
          {processing.state === 'error' && processing.detail && (
            <p className="mt-2 text-xs font-medium text-red-700" role="alert">
              {processing.detail}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
            Saved text preview
          </h3>
          {pageCount > 0 && (
            <span className="ui-kbd">
              Page {safeIndex + 1} of {pageCount}
            </span>
          )}
        </div>

        <div className="min-h-[280px] rounded-xl border border-slate-200/80 bg-[var(--surface)] p-4 shadow-[inset_0_1px_3px_rgba(15,23,42,0.04)] sm:p-5">
          {state.loading ? (
            <div className="space-y-3" role="status" aria-label="Loading saved text">
              <div className="ui-skeleton h-4 w-2/3" />
              <div className="ui-skeleton h-4 w-full" />
              <div className="ui-skeleton h-4 w-11/12" />
              <div className="ui-skeleton h-4 w-4/5" />
              <div className="ui-skeleton h-4 w-1/2" />
              <span className="sr-only">Loading saved text…</span>
            </div>
          ) : state.error ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500">
                <DocumentIcon className="h-5 w-5" />
              </div>
              <p className="max-w-sm text-sm leading-6 text-slate-600">{state.error}</p>
            </div>
          ) : pageText.trim().length === 0 ? (
            <p className="text-sm italic leading-6 text-slate-500">
              This page has no extracted text.
            </p>
          ) : (
            <div className="max-h-[48vh] overflow-y-auto whitespace-pre-wrap break-words pr-1 text-[15px] leading-7 text-slate-700">
              {pageText}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs leading-5 text-slate-500">
            Preview uses the saved extracted text. The original file is not stored.
          </p>
          {pageCount > 0 && (
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPageIndex((index) => Math.max(0, index - 1))}
                disabled={safeIndex <= 0}
                aria-label="Previous page"
              >
                <ChevronLeftIcon className="h-4 w-4" />
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPageIndex((index) => Math.min(pageCount - 1, index + 1))}
                disabled={safeIndex >= pageCount - 1}
                aria-label="Next page"
              >
                Next
                <ChevronRightIcon className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
