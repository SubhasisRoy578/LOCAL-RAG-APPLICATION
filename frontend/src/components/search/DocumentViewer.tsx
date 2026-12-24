import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Notice } from '@/components/ui/Notice';
import { getDocumentContent } from '@/lib/db';
import { describeStorageError } from '@/lib/storageErrors';
import { formatDate } from '@/lib/files';
import { formatMatchScores, matchModeLabel, type SearchMatch } from '@/lib/search';
import { splitHighlightedText } from '@/lib/highlight';

interface DocumentViewerProps {
  match: SearchMatch | null;
  /** Query used to highlight the matched words inside the chunk. */
  query?: string;
  /** Exact cited passage to highlight inside the page. */
  highlightText?: string;
  onClose: () => void;
}

interface ViewerState {
  loading: boolean;
  error: string | null;
  pages: string[];
}

export function DocumentViewer({
  match,
  query = '',
  highlightText,
  onClose,
}: DocumentViewerProps) {
  const [state, setState] = useState<ViewerState>({
    loading: false,
    error: null,
    pages: [],
  });
  const markRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!match) return;
    let active = true;
    setState({ loading: true, error: null, pages: [] });

    getDocumentContent(match.document.id)
      .then(({ text, chunks }) => {
        if (!active) return;
        if (text && text.pages.length > 0) {
          setState({ loading: false, error: null, pages: text.pages });
          return;
        }
        if (chunks.length > 0) {
          // Full text is missing. Rebuild pages from the saved chunks.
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
          error: describeStorageError(error, 'The saved text could not be read from this browser.'),
          pages: [],
        });
      });

    return () => {
      active = false;
    };
  }, [match]);

  // Bring the matching text into view when the text is ready.
  useEffect(() => {
    if (!state.loading && state.pages.length > 0 && markRef.current) {
      markRef.current.scrollIntoView({ block: 'start' });
    }
  }, [state.loading, state.pages, match, highlightText]);

  return (
    <Modal
      open={match !== null}
      title={match ? match.document.name : 'Document'}
      description={
        match
          ? `Page ${match.chunk.page} · ${matchModeLabel(match.mode)} · ${formatMatchScores(match)}`
          : undefined
      }
      onClose={onClose}
      size="xl"
    >
      {match && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Badge tone="indigo">Matching chunk {match.chunk.index + 1}</Badge>
            {highlightText && <Badge tone="amber">Cited passage</Badge>}
            <span>Page {match.chunk.page}</span>
            <span>·</span>
            <span>{matchModeLabel(match.mode)}</span>
            <span>·</span>
            <span>{formatMatchScores(match)}</span>
            <span>·</span>
            <span>Added {formatDate(match.document.addedAt)}</span>
          </div>

          {state.loading && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-4" role="status">
              <div className="ui-skeleton h-3 w-24" />
              <div className="ui-skeleton h-4 w-full" />
              <div className="ui-skeleton h-4 w-5/6" />
              <div className="ui-skeleton h-4 w-2/3" />
              <span className="sr-only">Loading saved text…</span>
            </div>
          )}

          {state.error && <Notice tone="warning">{state.error}</Notice>}

          {!state.loading &&
            !state.error &&
            state.pages.map((pageText, index) => {
              const pageNumber = index + 1;
              const isTarget = match.chunk.page === pageNumber;
              const citedPassage =
                highlightText && highlightText.length > 0 && pageText.includes(highlightText)
                  ? highlightText
                  : null;
              const passage = citedPassage ?? match.chunk.text;
              const highlightStart = isTarget ? pageText.indexOf(passage) : -1;
              const isCited = citedPassage !== null;
              return (
                <section
                  key={pageNumber}
                  className={`rounded-xl border p-4 sm:p-5 ${
                    isTarget
                      ? 'border-indigo-200 bg-indigo-50/30 shadow-sm'
                      : 'border-slate-200/80 bg-[var(--surface)]'
                  }`}
                >
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                    Page {pageNumber}
                    {isTarget ? (isCited ? ' · Cited passage' : ' · Matching page') : ''}
                  </h3>
                  <p className="whitespace-pre-wrap break-words text-[15px] leading-7 text-slate-700">
                    {highlightStart >= 0 ? (
                      <>
                        {pageText.slice(0, highlightStart)}
                        <mark
                          ref={markRef}
                          className={`rounded px-0.5 text-slate-900 ${
                            isCited ? 'bg-amber-200 ring-2 ring-amber-400/60' : 'bg-amber-100'
                          }`}
                        >
                          {splitHighlightedText(passage, query).map((segment, index) =>
                            segment.highlighted ? (
                              <span
                                key={index}
                                className="rounded bg-amber-300 px-0.5 font-medium"
                              >
                                {segment.text}
                              </span>
                            ) : (
                              <span key={index}>{segment.text}</span>
                            ),
                          )}
                        </mark>
                        {pageText.slice(highlightStart + passage.length)}
                      </>
                    ) : pageText.length > 0 ? (
                      pageText
                    ) : (
                      'This page has no text.'
                    )}
                  </p>
                </section>
              );
            })}

          <p className="text-xs leading-5 text-slate-500">
            LocalRAG shows the text saved from this document in this browser. The original file is
            not stored.
          </p>
        </div>
      )}
    </Modal>
  );
}
