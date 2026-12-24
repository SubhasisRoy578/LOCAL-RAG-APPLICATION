import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonStyles } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import {
  ArrowUpRightIcon,
  DocumentIcon,
  PencilIcon,
  TrashIcon,
  WorkspaceIcon,
} from '@/components/icons';
import { formatDate } from '@/lib/files';
import type { Workspace } from '@/types';

interface WorkspaceCardProps {
  workspace: Workspace;
  documentCount: number;
  embeddedCount: number;
  chunkCount: number;
  onEdit?: (workspace: Workspace) => void;
  onDelete?: (workspace: Workspace) => void;
}

export function WorkspaceCard({
  workspace,
  documentCount,
  embeddedCount,
  chunkCount,
  onEdit,
  onDelete,
}: WorkspaceCardProps) {
  const allEmbedded = documentCount > 0 && embeddedCount === documentCount;

  return (
    <Card className="ui-card-interactive group flex h-full flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50 to-sky-50 text-indigo-700 transition-colors group-hover:border-indigo-200">
          <WorkspaceIcon className="h-5 w-5" />
        </div>
        <div className="flex items-center gap-0.5">
          {onEdit && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onEdit(workspace)}
              aria-label={`Edit workspace ${workspace.name}`}
              title="Edit workspace"
              className="h-9 min-h-9 w-9 px-0 text-slate-500 hover:text-indigo-700"
            >
              <PencilIcon className="h-4 w-4" />
            </Button>
          )}
          {onDelete && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onDelete(workspace)}
              aria-label={`Delete workspace ${workspace.name}`}
              title="Delete workspace"
              className="h-9 min-h-9 w-9 px-0 text-slate-500 hover:text-red-700"
            >
              <TrashIcon className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <h2
        className="mt-4 truncate text-base font-semibold tracking-[-0.01em] text-slate-900"
        title={workspace.name}
      >
        {workspace.name}
      </h2>
      <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-[13px] leading-5 text-slate-500">
        {workspace.description || 'No description.'}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Badge tone="indigo">
          <DocumentIcon className="h-3.5 w-3.5" />
          {documentCount} {documentCount === 1 ? 'document' : 'documents'}
        </Badge>
        {documentCount > 0 && (
          <Badge tone={allEmbedded ? 'green' : 'amber'}>
            {allEmbedded ? 'Searchable' : `${embeddedCount} embedded`}
          </Badge>
        )}
        {chunkCount > 0 && <Badge>{chunkCount} chunks</Badge>}
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
        <span className="text-xs text-slate-500">
          {workspace.updatedAt
            ? `Updated ${formatDate(workspace.updatedAt)}`
            : `Created ${formatDate(workspace.createdAt)}`}
        </span>
        <Link
          to={`/documents?workspace=${encodeURIComponent(workspace.id)}`}
          className={buttonStyles({ variant: 'secondary', size: 'sm' })}
        >
          Open documents
          <ArrowUpRightIcon className="h-3.5 w-3.5" />
        </Link>
      </div>
    </Card>
  );
}
