import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input, Select } from '@/components/ui/FormControls';
import { Modal } from '@/components/ui/Modal';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { PlusIcon, SearchIcon, WorkspaceIcon } from '@/components/icons';
import { CreateWorkspaceForm } from '@/components/workspaces/CreateWorkspaceForm';
import { WorkspaceCard } from '@/components/workspaces/WorkspaceCard';
import { useApp } from '@/context/AppContext';
import { formatFileSize } from '@/lib/files';
import type { Workspace } from '@/types';

type WorkspaceSort = 'newest' | 'oldest' | 'name' | 'documents';

const WORKSPACE_SORT_LABEL: Record<WorkspaceSort, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  name: 'Name A–Z',
  documents: 'Most documents',
};

export function WorkspacesPage() {
  const { workspaces, documents, removeWorkspace } = useApp();
  const [createOpen, setCreateOpen] = useState(false);
  const [workspaceToEdit, setWorkspaceToEdit] = useState<Workspace | null>(null);
  const [workspaceToDelete, setWorkspaceToDelete] = useState<Workspace | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<WorkspaceSort>('newest');

  const workspaceDocuments = (workspaceId: string) =>
    documents.filter((doc) => doc.workspaceId === workspaceId);

  const documentCount = (workspaceId: string) => workspaceDocuments(workspaceId).length;
  const embeddedCount = (workspaceId: string) =>
    workspaceDocuments(workspaceId).filter((doc) => doc.embeddingStatus === 'ready').length;
  const chunkCount = (workspaceId: string) =>
    workspaceDocuments(workspaceId).reduce((sum, doc) => sum + (doc.chunkCount ?? 0), 0);

  const visibleWorkspaces = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? workspaces.filter(
          (workspace) =>
            workspace.name.toLowerCase().includes(needle) ||
            workspace.description.toLowerCase().includes(needle),
        )
      : workspaces;
    const entries = filtered.map((workspace, index) => ({
      workspace,
      index,
      created: (() => {
        const time = Date.parse(workspace.createdAt);
        return Number.isFinite(time) ? time : null;
      })(),
      documents: documents.filter((doc) => doc.workspaceId === workspace.id).length,
    }));
    entries.sort((a, b) => {
      switch (sort) {
        case 'newest':
        case 'oldest': {
          if (a.created === null && b.created === null) return a.index - b.index;
          if (a.created === null) return 1;
          if (b.created === null) return -1;
          if (a.created !== b.created) {
            return sort === 'newest' ? b.created - a.created : a.created - b.created;
          }
          return a.index - b.index;
        }
        case 'name':
          return (
            a.workspace.name.localeCompare(b.workspace.name, undefined, {
              sensitivity: 'base',
            }) || a.index - b.index
          );
        case 'documents':
          return b.documents - a.documents || a.index - b.index;
      }
    });
    return entries.map((entry) => entry.workspace);
  }, [workspaces, documents, query, sort]);

  const handleConfirmDelete = async () => {
    if (!workspaceToDelete || deleting) return;
    const target = workspaceToDelete;
    const targetDocumentCount = documentCount(target.id);
    setDeleting(true);
    setNotice(null);
    try {
      const result = await removeWorkspace(target.id);
      setWorkspaceToDelete(null);
      setWorkspaceToEdit((current) => (current?.id === target.id ? null : current));
      if (result.failedIds.length > 0) {
        setNotice({
          tone: 'warning',
          text: `Stored text, chunks or embeddings for ${result.failedIds.length} ${result.failedIds.length === 1 ? 'document' : 'documents'} could not be deleted. The workspace and those documents stay so you can try again.`,
        });
      } else {
        setNotice({
          tone: 'success',
          text:
            targetDocumentCount > 0
              ? `Deleted ${target.name} and ${targetDocumentCount} ${targetDocumentCount === 1 ? 'document' : 'documents'} from this browser.`
              : `Deleted ${target.name}.`,
        });
      }
    } finally {
      setDeleting(false);
    }
  };

  const deleteCount = workspaceToDelete ? documentCount(workspaceToDelete.id) : 0;
  const totalChunks = documents.reduce((sum, doc) => sum + (doc.chunkCount ?? 0), 0);
  const totalEmbedded = documents.filter((doc) => doc.embeddingStatus === 'ready').length;
  const totalSize = documents.reduce((sum, doc) => sum + doc.size, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Workspaces"
        description="Group related documents in separate workspaces."
        action={
          <Button onClick={() => setCreateOpen(true)}>
            <PlusIcon className="h-4 w-4" />
            New workspace
          </Button>
        }
      />

      {notice && (
        <Notice tone={notice.tone === 'warning' ? 'warning' : 'success'}>
          {notice.text}
        </Notice>
      )}

      {workspaces.length === 0 ? (
        <div className="ui-card overflow-hidden">
          <EmptyState
            icon={<WorkspaceIcon className="h-5 w-5" />}
            title="No workspaces yet"
            description="Create your first workspace. You can add PDF, TXT and Markdown files to it on the Documents page."
            action={
              <Button onClick={() => setCreateOpen(true)}>
                <PlusIcon className="h-4 w-4" />
                Create workspace
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <div className="ui-card flex flex-wrap items-center gap-2 px-4 py-3.5 sm:px-5">
            <Badge tone="indigo">
              {workspaces.length} {workspaces.length === 1 ? 'workspace' : 'workspaces'}
            </Badge>
            <Badge>{documents.length} documents</Badge>
            <Badge>{totalChunks} chunks</Badge>
            <Badge tone={documents.length > 0 && totalEmbedded === documents.length ? 'green' : 'amber'}>
              {totalEmbedded} embedded
            </Badge>
            <span className="ml-auto text-xs font-medium text-slate-500">
              {formatFileSize(totalSize)} of source files
            </span>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative sm:max-w-sm sm:flex-1">
              <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <Input
                aria-label="Search workspaces"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search name or description"
                className="pl-10"
              />
            </div>
            <div className="sm:ml-auto sm:w-52">
              <label htmlFor="workspace-sort" className="sr-only">
                Sort workspaces
              </label>
              <Select
                id="workspace-sort"
                value={sort}
                onChange={(event) => setSort(event.target.value as WorkspaceSort)}
                className="py-2"
              >
                {(Object.keys(WORKSPACE_SORT_LABEL) as WorkspaceSort[]).map((option) => (
                  <option key={option} value={option}>
                    {WORKSPACE_SORT_LABEL[option]}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <p className="text-sm text-slate-500">
            Showing {visibleWorkspaces.length} of {workspaces.length}{' '}
            {workspaces.length === 1 ? 'workspace' : 'workspaces'}
          </p>

          {visibleWorkspaces.length === 0 ? (
            <div className="ui-card overflow-hidden">
              <EmptyState
                icon={<SearchIcon className="h-5 w-5" />}
                title="No workspaces match your search"
                description="Try a different name or clear the search."
                action={
                  <Button variant="secondary" onClick={() => setQuery('')}>
                    Clear search
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {visibleWorkspaces.map((workspace) => (
                <WorkspaceCard
                  key={workspace.id}
                  workspace={workspace}
                  documentCount={documentCount(workspace.id)}
                  embeddedCount={embeddedCount(workspace.id)}
                  chunkCount={chunkCount(workspace.id)}
                  onEdit={setWorkspaceToEdit}
                  onDelete={setWorkspaceToDelete}
                />
              ))}
            </div>
          )}
        </>
      )}

      <Modal
        open={createOpen}
        title="New workspace"
        description="Give the workspace a name and an optional description."
        onClose={() => setCreateOpen(false)}
      >
        <CreateWorkspaceForm
          onCreated={() => setCreateOpen(false)}
          onCancel={() => setCreateOpen(false)}
        />
      </Modal>

      <Modal
        open={workspaceToEdit !== null}
        title="Edit workspace"
        description="Change the workspace name or description."
        onClose={() => setWorkspaceToEdit(null)}
      >
        {workspaceToEdit && (
          <CreateWorkspaceForm
            key={workspaceToEdit.id}
            workspace={workspaceToEdit}
            onCreated={() => setWorkspaceToEdit(null)}
            onCancel={() => setWorkspaceToEdit(null)}
          />
        )}
      </Modal>

      <Modal
        open={workspaceToDelete !== null}
        title="Delete workspace?"
        description="This action cannot be undone."
        onClose={() => {
          if (!deleting) setWorkspaceToDelete(null);
        }}
      >
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-6 text-red-800">
          Delete <span className="font-semibold">{workspaceToDelete?.name}</span>?
          {deleteCount > 0 && (
            <>
              {' '}
              This also removes {deleteCount} {deleteCount === 1 ? 'document' : 'documents'} from
              the list and deletes the saved text, chunks and embeddings from this browser.
            </>
          )}
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={() => setWorkspaceToDelete(null)}
            disabled={deleting}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => void handleConfirmDelete()}
            disabled={deleting}
          >
            {deleting ? 'Deleting…' : 'Delete workspace'}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
