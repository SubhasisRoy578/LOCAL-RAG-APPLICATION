import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Notice } from '@/components/ui/Notice';
import { getDocumentContent } from '@/lib/db';
import { describeStorageError } from '@/lib/storageErrors';
import type { InsightCitation } from '@/lib/insights';

interface CitationDialogProps {
  citation: InsightCitation | null;
  onClose: () => void;
}

interface DialogState {
  loading: boolean;
  error: string | null;
  pages: string[];
}

/** Show the saved page of a cited document and highlight the exact quote. */
export function CitationDialog({ citation, onClose }: CitationDialogProps) {
  const [state, setState] = useState<DialogState>({ loading: false, error: null, pages: [] });

  useEffect(() => {
    if (!citation) return;
    let active = true;
    setState({ loading: true, error: null, pages: [] });

    getDocumentContent(citation.documentId)
      .then(({ text, chunks }) => {
        if (!active) return;
        if (text && text.pages.length > 0) {
          setState({ loading: false, error: null, pages: text.pages });
          return;
        }
        if (chunks.length > 0) {
          const pageCount = Math.max(...chunks.map((chunk) => chunk.page));
          const pages: string[] = [];
          for (let page = 1; page <= pageCount; page += 1) {
            pages.push(
              chunks
                .filter((chunk) => chunk.page === page)
                .sort((a, b) => a.index - b.index)
                .map((chunk) => chunk.text)
                .join('\n\n'),
            );
          }
          setState({ loading: false, error: null, pages });
          return;
        }
        setState({
          loading: false,
          error: 'The saved text for this document was not found. Process the file again.',
          pages: [],
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          loading: false,
          error: describeStorageError(
            error,
            'The saved text could not be read from this browser.',
          ),
          pages: [],
        });
      });

    return () => {
      active = false;
    };
  }, [citation]);

  const pageText = citation ? (state.pages[citation.page - 1] ?? '') : '';
  const quote = citation?.quote ?? '';
  const highlightStart = pageText && quote ? pageText.indexOf(quote) : -1;

  return (
    <Modal
      open={citation !== null}
      title={citation ? citation.documentName : 'Citation'}
      description={
        citation
          ? `Page ${citation.page} · chunk ${citation.chunkIndex + 1}`
          : undefined
      }
      onClose={onClose}
      size="xl"
    >
      {citation && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Badge tone="amber">Cited fact</Badge>
            <span>Page {citation.page}</span>
            <span>·</span>
            <span>chunk {citation.chunkIndex + 1}</span>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-amber-800">
              Quote from the document
            </p>
            <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-7 text-slate-800">
              “{citation.quote}”
            </p>
          </div>

          {state.loading && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-4" role="status">
              <div className="ui-skeleton h-3 w-24" />
              <div className="ui-skeleton h-4 w-full" />
              <div className="ui-skeleton h-4 w-5/6" />
              <span className="sr-only">Loading saved text…</span>
            </div>
          )}

          {state.error && <Notice tone="warning">{state.error}</Notice>}

          {!state.loading && !state.error && pageText.length > 0 && (
            <section className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 sm:p-5">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                Page {citation.page}
              </h3>
              <p className="whitespace-pre-wrap break-words text-[15px] leading-7 text-slate-700">
                {highlightStart >= 0 ? (
                  <>
                    {pageText.slice(0, highlightStart)}
                    <mark className="rounded bg-amber-200 px-0.5 text-slate-900 ring-2 ring-amber-400/60">
                      {quote}
                    </mark>
                    {pageText.slice(highlightStart + quote.length)}
                  </>
                ) : (
                  pageText
                )}
              </p>
            </section>
          )}

          <p className="text-xs leading-5 text-slate-500">
            LocalRAG shows the text saved from this document in this browser. The quote is an exact
            part of the saved text.
          </p>
        </div>
      )}
    </Modal>
  );
}
