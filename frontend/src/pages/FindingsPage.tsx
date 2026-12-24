import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonStyles } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { BookmarkIcon, InsightsIcon, TrashIcon } from '@/components/icons';
import { CitationDialog } from '@/components/insights/CitationDialog';
import { formatDate } from '@/lib/files';
import {
  FINDING_KIND_LABEL,
  loadFindings,
  removeFinding,
  saveFindings,
  type FindingKind,
  type SavedFinding,
} from '@/lib/findings';
import type { InsightCitation } from '@/lib/insights';

const KIND_TONE: Record<FindingKind, 'indigo' | 'amber' | 'green' | 'violet'> = {
  summary: 'indigo',
  'key-fact': 'amber',
  topic: 'green',
  comparison: 'violet',
};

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

export function FindingsPage() {
  const [findings, setFindings] = useState<SavedFinding[]>(() => loadFindings());
  const [citation, setCitation] = useState<InsightCitation | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);

  const persist = (next: SavedFinding[], successText: string | null) => {
    const saved = saveFindings(next);
    setFindings(next);
    if (!saved) {
      setNotice({
        tone: 'warning',
        text: 'Saved findings could not be stored in this browser. Storage may be full or blocked.',
      });
      return;
    }
    setNotice(successText ? { tone: 'success', text: successText } : null);
  };

  const handleDelete = (finding: SavedFinding) => {
    persist(removeFinding(findings, finding.id), `Deleted “${finding.title}”.`);
  };

  const handleClear = () => {
    setConfirmClear(false);
    persist([], 'Deleted all saved findings.');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Saved findings"
        description="Revisit summaries, key information, topics and comparisons that you saved. Every finding keeps its source citations. Data stays in this browser."
        action={
          <Link to="/insights" className={buttonStyles({ variant: 'secondary' })}>
            <InsightsIcon className="h-4 w-4" />
            Open Insights
          </Link>
        }
      />

      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}

      {findings.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BookmarkIcon className="h-5 w-5" />}
            title="No saved findings yet"
            description="Open Insights to analyze a document or compare two documents. Use a Save button to keep useful results here with their citations."
            action={
              <Link to="/insights" className={buttonStyles()}>
                Open Insights
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">
              {findings.length} saved {findings.length === 1 ? 'finding' : 'findings'} in this
              browser.
            </p>
            <Button variant="secondary" size="sm" onClick={() => setConfirmClear(true)}>
              <TrashIcon className="h-4 w-4" />
              Clear all findings
            </Button>
          </div>

          <ul className="space-y-4">
            {findings.map((finding) => {
              const citations = uniqueCitations(finding.citations);
              return (
                <li key={finding.id}>
                  <Card className="overflow-hidden">
                    <div className="border-b border-slate-200/80 bg-slate-50/40 px-5 py-3.5 sm:px-6">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={KIND_TONE[finding.kind]}>
                              {FINDING_KIND_LABEL[finding.kind]}
                            </Badge>
                            <span className="text-xs text-slate-500">
                              Saved {formatDate(finding.createdAt)}
                            </span>
                          </div>
                          <h2 className="mt-1.5 break-words text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                            {finding.title}
                          </h2>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDelete(finding)}
                          aria-label={`Delete finding ${finding.title}`}
                        >
                          <TrashIcon className="h-4 w-4" />
                          Delete
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-4 p-5 sm:p-6">
                      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
                        {finding.text}
                      </p>
                      <div className="border-t border-slate-100 pt-4">
                        <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                          Sources ({citations.length})
                        </h3>
                        <ul className="mt-2.5 grid gap-2 sm:grid-cols-2">
                          {citations.map((item, index) => (
                            <li key={`${item.chunkId}-${index}`} className="flex">
                              <button
                                type="button"
                                onClick={() => setCitation(item)}
                                className="group w-full rounded-xl border border-slate-200 bg-[var(--surface)] p-3.5 text-left transition-[border-color,background-color,box-shadow] duration-150 hover:border-indigo-300 hover:bg-indigo-50/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-indigo-500/40"
                              >
                                <span className="sr-only">
                                  Open finding citation: {item.documentName}, page {item.page}
                                </span>
                                <span className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className="flex h-5 min-w-5 items-center justify-center rounded-md bg-indigo-50 px-1.5 text-xs font-bold text-indigo-700">
                                    {index + 1}
                                  </span>
                                  <span
                                    className="max-w-[240px] truncate text-[13px] font-semibold text-slate-900 group-hover:text-indigo-700"
                                    title={item.documentName}
                                  >
                                    {item.documentName}
                                  </span>
                                  <Badge>Page {item.page}</Badge>
                                </span>
                                <span className="mt-2 block whitespace-pre-wrap break-words text-xs leading-5 text-slate-600">
                                  “{item.quote}”
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <CitationDialog citation={citation} onClose={() => setCitation(null)} />

      <Modal
        open={confirmClear}
        title="Clear all saved findings?"
        description="This removes every saved finding and its citations from this browser. Your documents do not change."
        onClose={() => setConfirmClear(false)}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmClear(false)}>
            Cancel
          </Button>
          <Button variant="danger" onClick={handleClear}>
            Clear findings
          </Button>
        </div>
      </Modal>
    </div>
  );
}
