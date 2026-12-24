import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { ProcessingStatus } from '@/components/documents/ProcessingStatus';
import { InfoIcon } from '@/components/icons';
import { ANSWER_MODEL_NAME } from '@/lib/answerConfig';
import {
  INSUFFICIENT_ANSWER_TEXT,
  type AnswerCitation,
  type GeneratedAnswer,
} from '@/lib/answer';

interface AnswerCardProps {
  answer: GeneratedAnswer;
  loading: boolean;
  cancelling: boolean;
  stage: string;
  percent: number;
  notice: string | null;
  hasLocalAnswer: boolean;
  localSucceeded: boolean;
  onGenerateLocal: () => void;
  onCancel: () => void;
  onShowQuoted: () => void;
  onOpenCitation: (citation: AnswerCitation) => void;
}

export function AnswerCard({
  answer,
  loading,
  cancelling,
  stage,
  percent,
  notice,
  hasLocalAnswer,
  localSucceeded,
  onGenerateLocal,
  onCancel,
  onShowQuoted,
  onOpenCitation,
}: AnswerCardProps) {
  const methodLabel =
    answer.method === 'local-model' ? 'Local model' : 'Quoted from documents';

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Answer"
        description="Built from the most relevant retrieved chunks. No outside facts are added."
        icon={<InfoIcon className="h-[18px] w-[18px]" />}
        action={
          <Badge tone={answer.method === 'local-model' ? 'green' : 'slate'}>
            {methodLabel}
          </Badge>
        }
      />
      <div className="space-y-5 p-5 sm:p-6">
        {loading && (
          <ProcessingStatus
            title="Creating an answer with the local model"
            stage={stage}
            percent={percent}
            cancelling={cancelling}
            onCancel={onCancel}
          />
        )}

        {notice && !loading && <Notice tone="warning">{notice}</Notice>}

        {answer.note && answer.status !== 'insufficient' && !loading && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-800">
            {answer.note}
          </p>
        )}

        {answer.status === 'insufficient' ? (
          <Notice tone="warning">
            <p className="font-semibold">{INSUFFICIENT_ANSWER_TEXT}</p>
            {answer.note && <p className="mt-1 text-xs leading-5">{answer.note}</p>}
          </Notice>
        ) : (
          <>
            <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-[15px] leading-7 text-slate-700 sm:p-5">
              {answer.sentences.map((sentence, index) => (
                <p key={`${index}-${sentence.text.slice(0, 20)}`}>
                  {sentence.text}{' '}
                  {sentence.citations.map((number) => {
                    const citation = answer.citations.find(
                      (item) => item.number === number,
                    );
                    if (!citation) return null;
                    return (
                      <button
                        key={number}
                        type="button"
                        onClick={() => onOpenCitation(citation)}
                        title={`${citation.documentName} · page ${citation.page}`}
                        aria-label={`Open citation ${number}: ${citation.documentName}, page ${citation.page}`}
                        className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-indigo-200 bg-indigo-50 px-1.5 align-baseline text-xs font-bold text-indigo-700 transition-colors hover:bg-indigo-100 focus-visible:ring-2 focus-visible:ring-indigo-500/40"
                      >
                        [{number}]
                      </button>
                    );
                  })}
                </p>
              ))}
            </div>

            {answer.citations.length > 0 && (
              <div className="border-t border-slate-100 pt-4">
                <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                  Sources
                </h3>
                <ol className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {answer.citations.map((citation) => (
                    <li key={`${citation.id}-${citation.number}`} className="flex">
                      <button
                        type="button"
                        onClick={() => onOpenCitation(citation)}
                        className="group w-full rounded-xl border border-slate-200 bg-[var(--surface)] p-3.5 text-left transition-[border-color,background-color,box-shadow] duration-150 hover:border-indigo-300 hover:bg-indigo-50/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-indigo-500/40"
                      >
                        <span className="sr-only">Open source {citation.number}: </span>
                        <span className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="flex h-5 min-w-5 items-center justify-center rounded-md bg-indigo-50 px-1.5 text-xs font-bold text-indigo-700">
                            {citation.number}
                          </span>
                          <span
                            className="max-w-[240px] truncate text-[13px] font-semibold text-slate-900 group-hover:text-indigo-700"
                            title={citation.documentName}
                          >
                            {citation.documentName}
                          </span>
                          <Badge>Page {citation.page}</Badge>
                          <span className="text-slate-500">
                            chunk {citation.chunkIndex + 1}
                          </span>
                        </span>
                        <span className="mt-2 block whitespace-pre-wrap break-words text-xs leading-5 text-slate-600">
                          “{citation.quote}”
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}

        {!loading && answer.status === 'answered' && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
            {!hasLocalAnswer ? (
              <Button variant="secondary" size="sm" onClick={onGenerateLocal}>
                Generate with local AI model
              </Button>
            ) : (
              <>
                {!localSucceeded && (
                  <Button variant="secondary" size="sm" onClick={onGenerateLocal}>
                    Try local model again
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={onShowQuoted}>
                  Show quoted answer
                </Button>
              </>
            )}
            <p className="min-w-[200px] flex-1 text-xs leading-5 text-slate-500">
              {hasLocalAnswer && localSucceeded
                ? `Written by ${ANSWER_MODEL_NAME} in this browser from the sources above.`
                : `Runs in this browser with ${ANSWER_MODEL_NAME}. The model downloads once on first use. If it is unavailable, the quoted answer stays.`}
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}
