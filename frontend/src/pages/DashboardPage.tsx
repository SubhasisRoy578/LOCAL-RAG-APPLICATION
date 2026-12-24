import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { buttonStyles } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatCard } from '@/components/ui/StatCard';
import {
  ArrowUpRightIcon,
  DatabaseIcon,
  DocumentIcon,
  InfoIcon,
  LayersIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  WorkspaceIcon,
} from '@/components/icons';
import { useApp } from '@/context/AppContext';
import { KIND_LABEL, formatDate, formatFileSize } from '@/lib/files';
import type { DocumentFile } from '@/types';

const KIND_TONE: Record<DocumentFile['kind'], 'red' | 'sky' | 'violet'> = {
  pdf: 'red',
  txt: 'sky',
  md: 'violet',
};

const KIND_ICON_CLASSES: Record<DocumentFile['kind'], string> = {
  pdf: 'border-red-200 bg-red-50 text-red-700',
  txt: 'border-sky-200 bg-sky-50 text-sky-700',
  md: 'border-violet-200 bg-violet-50 text-violet-700',
};

export function DashboardPage() {
  const { workspaces, documents } = useApp();
  const totalSize = documents.reduce((sum, doc) => sum + doc.size, 0);
  const embeddedCount = documents.filter((doc) => doc.embeddingStatus === 'ready').length;
  const recentDocuments = documents.slice(0, 5);
  const recentWorkspaces = workspaces.slice(0, 3);

  const workspaceName = (id: string) =>
    workspaces.find((workspace) => workspace.id === id)?.name ?? 'Unknown workspace';

  const documentCount = (workspaceId: string) =>
    documents.filter((doc) => doc.workspaceId === workspaceId).length;

  const isEmpty = workspaces.length === 0 && documents.length === 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="A summary of your local workspaces and documents."
        action={
          <>
            {documents.length > 0 && (
              <Link to="/search" className={buttonStyles({ variant: 'secondary' })}>
                <SearchIcon className="h-4 w-4" />
                Search documents
              </Link>
            )}
            <Link to="/workspaces" className={buttonStyles()}>
              <PlusIcon className="h-4 w-4" />
              New workspace
            </Link>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Workspaces"
          value={String(workspaces.length)}
          hint="Groups of related documents"
          icon={<LayersIcon className="h-5 w-5" />}
          tone="indigo"
        />
        <StatCard
          label="Documents"
          value={String(documents.length)}
          hint="PDF, TXT and Markdown files added"
          icon={<DocumentIcon className="h-5 w-5" />}
          tone="sky"
        />
        <StatCard
          label="Searchable"
          value={`${embeddedCount} / ${documents.length}`}
          hint="Documents with saved embeddings"
          icon={<SearchIcon className="h-5 w-5" />}
          tone="emerald"
        />
        <StatCard
          label="Total file size"
          value={formatFileSize(totalSize)}
          hint="Size of the added files"
          icon={<DatabaseIcon className="h-5 w-5" />}
          tone="violet"
        />
      </div>

      {isEmpty && (
        <Card className="overflow-hidden border-indigo-200/80 bg-gradient-to-br from-indigo-50/80 via-[var(--surface)] to-sky-50/60 p-6 sm:p-8">
          <div className="grid gap-7 lg:grid-cols-[1.15fr_1fr] lg:items-center">
            <div>
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-indigo-200 bg-[var(--surface)] text-indigo-700 shadow-sm">
                <ShieldIcon className="h-5 w-5" />
              </div>
              <h2 className="mt-4 text-xl font-semibold tracking-[-0.02em] text-slate-900">
                Start with a workspace
              </h2>
              <p className="mt-2 max-w-xl text-sm leading-6 text-slate-600">
                Create a workspace, add PDF, TXT or Markdown files, then search them by keyword
                or meaning. Everything stays in this browser.
              </p>
              <div className="mt-5 flex flex-wrap gap-2.5">
                <Link to="/workspaces" className={buttonStyles()}>
                  <PlusIcon className="h-4 w-4" />
                  Create workspace
                </Link>
                <Link to="/documents" className={buttonStyles({ variant: 'secondary' })}>
                  Open Documents
                </Link>
              </div>
            </div>

            <ol className="space-y-3">
              {[
                ['1', 'Create a workspace', 'Give a group of documents a clear home.'],
                ['2', 'Add your files', 'Extract text, split chunks and save embeddings.'],
                ['3', 'Search or ask', 'Use keywords, meaning or a local answer with sources.'],
              ].map(([step, title, text]) => (
                <li
                  key={step}
                  className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-[var(--surface)]/70 p-3.5 backdrop-blur-sm"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-xs font-bold text-white">
                    {step}
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{title}</p>
                    <p className="mt-0.5 text-xs leading-5 text-slate-500">{text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="overflow-hidden lg:col-span-3">
          <CardHeader
            title="Recent documents"
            description="The latest files you added"
            icon={<DocumentIcon className="h-[18px] w-[18px]" />}
            action={
              documents.length > 0 && (
                <Link
                  to="/documents"
                  className="inline-flex items-center gap-1 rounded-lg text-sm font-semibold text-indigo-700 transition-colors hover:text-indigo-800"
                >
                  View all
                  <ArrowUpRightIcon className="h-3.5 w-3.5" />
                </Link>
              )
            }
          />
          {recentDocuments.length === 0 ? (
            <EmptyState
              icon={<DocumentIcon className="h-5 w-5" />}
              title="No documents yet"
              description="Go to Documents to add PDF, TXT or Markdown files to a workspace."
              action={
                <Link to="/documents" className={buttonStyles({ variant: 'secondary' })}>
                  Open Documents
                </Link>
              }
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {recentDocuments.map((doc) => (
                <li key={doc.id}>
                  <Link
                    to={`/documents?workspace=${encodeURIComponent(doc.workspaceId)}`}
                    className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-slate-50/70 sm:px-6"
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${KIND_ICON_CLASSES[doc.kind]}`}
                    >
                      <DocumentIcon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-sm font-semibold text-slate-900"
                        title={doc.name}
                      >
                        {doc.name}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {workspaceName(doc.workspaceId)} · {formatFileSize(doc.size)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <Badge tone={KIND_TONE[doc.kind]}>{KIND_LABEL[doc.kind]}</Badge>
                      <span className="hidden text-xs text-slate-500 sm:inline">
                        {formatDate(doc.addedAt)}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-6 lg:col-span-2">
          <Card className="overflow-hidden">
            <CardHeader
              title="Workspaces"
              icon={<WorkspaceIcon className="h-[18px] w-[18px]" />}
              action={
                workspaces.length > 0 && (
                  <Link
                    to="/workspaces"
                    className="inline-flex items-center gap-1 rounded-lg text-sm font-semibold text-indigo-700 transition-colors hover:text-indigo-800"
                  >
                    View all
                    <ArrowUpRightIcon className="h-3.5 w-3.5" />
                  </Link>
                )
              }
            />
            {recentWorkspaces.length === 0 ? (
              <EmptyState
                icon={<WorkspaceIcon className="h-5 w-5" />}
                title="No workspaces"
                description="Create a workspace to group your documents."
              />
            ) : (
              <ul className="divide-y divide-slate-100">
                {recentWorkspaces.map((workspace) => (
                  <li key={workspace.id}>
                    <Link
                      to={`/documents?workspace=${encodeURIComponent(workspace.id)}`}
                      className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-slate-50/70 sm:px-6"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
                        <WorkspaceIcon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {workspace.name}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {documentCount(workspace.id)}{' '}
                          {documentCount(workspace.id) === 1 ? 'document' : 'documents'}
                        </p>
                      </div>
                      <ArrowUpRightIcon className="h-4 w-4 shrink-0 text-slate-500" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5 sm:p-6">
            <div className="flex items-start gap-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50 to-sky-50 text-indigo-700">
                <InfoIcon className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
                    Local search and answers
                  </h2>
                  <Badge tone="green">On this device</Badge>
                </div>
                <ul className="mt-2.5 space-y-2 text-[13px] leading-5 text-slate-500">
                  <li>
                    Text extraction, chunking and embeddings run in your browser with the
                    all-MiniLM-L6-v2 model.
                  </li>
                  <li>
                    Hybrid search combines BM25 keyword matches with meaning matches using
                    Reciprocal Rank Fusion.
                  </li>
                  <li>
                    Grounded answers use a local Qwen2.5 model that downloads once, with
                    clickable citations to your documents.
                  </li>
                </ul>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
