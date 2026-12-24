import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Field, Select } from '@/components/ui/FormControls';
import { Modal } from '@/components/ui/Modal';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  DatabaseIcon,
  DownloadIcon,
  InfoIcon,
  ShieldIcon,
  UploadIcon,
} from '@/components/icons';
import { useApp } from '@/context/AppContext';
import {
  BACKUP_MIME_TYPE,
  BackupCancelledError,
  BackupError,
  applyBackup,
  createBackupZip,
  findImportConflicts,
  parseBackupZip,
  planRestore,
  type BackupBundle,
  type BackupScope,
  type ConflictStrategy,
  type ImportConflictSummary,
} from '@/lib/backup';
import { downloadBytesFile } from '@/lib/download';
import { formatFileSize } from '@/lib/files';

interface BusyState {
  kind: 'export' | 'import';
  stage: string;
  percent: number;
}

interface NoticeState {
  tone: 'success' | 'warning' | 'error' | 'info';
  text: string;
}

interface PreviewState {
  fileName: string;
  fileSize: number;
  bundle: BackupBundle;
  conflicts: ImportConflictSummary;
}

const SCOPE_LABEL: Record<BackupScope, string> = {
  full: 'All local data',
  workspace: 'One workspace',
  document: 'One document',
};

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function BackupPage() {
  const { workspaces, documents, settings, refreshFromStorage } = useApp();
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [workspaceId, setWorkspaceId] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [strategy, setStrategy] = useState<ConflictStrategy>('skip');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeWorkspaceId = workspaces.some((workspace) => workspace.id === workspaceId)
    ? workspaceId
    : (workspaces[0]?.id ?? '');
  const activeDocumentId = documents.some((document) => document.id === documentId)
    ? documentId
    : (documents[0]?.id ?? '');

  // Stop an export or import that this page started when the page closes.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const planResult = useMemo(() => {
    if (!preview) return null;
    try {
      return {
        plan: planRestore(preview.bundle, strategy, { workspaces, documents }),
        error: null as string | null,
      };
    } catch (error) {
      return {
        plan: null,
        error:
          error instanceof BackupError
            ? error.message
            : 'The backup could not be prepared for restore. Check the backup file.',
      };
    }
  }, [preview, strategy, workspaces, documents]);

  const handleJobError = (error: unknown, fallback: string) => {
    if (error instanceof BackupCancelledError) {
      setNotice({ tone: 'warning', text: error.message });
    } else if (error instanceof BackupError) {
      setNotice({ tone: 'error', text: error.message });
    } else {
      setNotice({ tone: 'error', text: fallback });
    }
  };

  const handleCancelJob = () => {
    const controller = abortRef.current;
    if (!controller || controller.signal.aborted) return;
    setCancelling(true);
    setBusy((prev) => (prev ? { ...prev, stage: 'Cancelling…' } : prev));
    controller.abort();
  };

  const handleExport = async (scope: BackupScope, scopeId: string | null) => {
    if (busy) return;
    setNotice(null);
    setCancelling(false);
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy({ kind: 'export', stage: 'Preparing backup', percent: 0 });
    try {
      const result = await createBackupZip({
        scope,
        scopeId,
        workspaces,
        documents,
        settings,
        signal: controller.signal,
        onProgress: (progress) =>
          setBusy({
            kind: 'export',
            stage: progress.stage,
            percent: progress.percent,
          }),
      });
      downloadBytesFile(result.filename, result.bytes, BACKUP_MIME_TYPE);
      const counts = result.manifest.counts;
      const summary = `${result.filename} was saved. It has ${countLabel(counts.workspaces, 'workspace', 'workspaces')}, ${countLabel(counts.documents, 'document', 'documents')}, ${countLabel(counts.chunks, 'chunk', 'chunks')} and ${countLabel(counts.embeddings, 'embedding', 'embeddings')}.`;
      if (result.manifest.notes.length > 0) {
        setNotice({
          tone: 'warning',
          text: `${summary} ${result.manifest.notes.join(' ')}`,
        });
      } else {
        setNotice({ tone: 'success', text: summary });
      }
    } catch (error) {
      handleJobError(error, 'The export could not be completed. Try again.');
    } finally {
      abortRef.current = null;
      setBusy(null);
      setCancelling(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    setPreview(null);
    setConfirmOpen(false);
    setNotice(null);
    setStrategy('skip');
    setCancelling(false);
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy({ kind: 'import', stage: 'Reading backup file', percent: 5 });
    try {
      const buffer = await file.arrayBuffer();
      if (controller.signal.aborted) {
        throw new BackupCancelledError('The import was cancelled. No data was changed.');
      }
      setBusy({ kind: 'import', stage: 'Checking the backup', percent: 25 });
      const bundle = parseBackupZip(new Uint8Array(buffer));
      if (controller.signal.aborted) {
        throw new BackupCancelledError('The import was cancelled. No data was changed.');
      }
      const conflicts = findImportConflicts(bundle, workspaces, documents);
      setPreview({ fileName: file.name, fileSize: file.size, bundle, conflicts });
      setBusy({ kind: 'import', stage: 'Backup checked', percent: 40 });
      setNotice({
        tone: 'info',
        text: 'The backup is valid. Review the details, then choose Restore backup.',
      });
    } catch (error) {
      handleJobError(
        error,
        'The backup file could not be read. Check that it is a LocalRAG backup file.',
      );
    } finally {
      abortRef.current = null;
      setBusy(null);
      setCancelling(false);
    }
  };

  const handleRestore = async () => {
    if (!preview || busy) return;
    setConfirmOpen(false);
    setNotice(null);
    setCancelling(false);
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy({ kind: 'import', stage: 'Checking saved data', percent: 40 });
    try {
      const outcome = await applyBackup(preview.bundle, strategy, {
        signal: controller.signal,
        onProgress: (progress) =>
          setBusy({
            kind: 'import',
            stage: progress.stage,
            percent: Math.max(40, progress.percent),
          }),
      });
      const restoredDocuments = outcome.documentsAdded + outcome.documentsReplaced;
      const parts = [
        `${countLabel(restoredDocuments, 'document', 'documents')} restored (${outcome.documentsAdded} added, ${outcome.documentsReplaced} replaced, ${outcome.documentsSkipped} skipped)`,
        `${countLabel(outcome.chunksRestored, 'chunk', 'chunks')} and ${countLabel(outcome.embeddingsRestored, 'embedding', 'embeddings')}`,
      ];
      const workspaceTotal =
        outcome.workspacesAdded + outcome.workspacesReplaced + outcome.workspacesSkipped;
      if (workspaceTotal > 0) {
        parts.push(
          `${countLabel(outcome.workspacesAdded, 'workspace', 'workspaces')} added, ${outcome.workspacesReplaced} replaced, ${outcome.workspacesSkipped} skipped`,
        );
      }
      if (outcome.findingsAdded > 0) {
        parts.push(`${countLabel(outcome.findingsAdded, 'saved finding', 'saved findings')} added`);
      }
      if (outcome.searchesAdded > 0) {
        parts.push(`${countLabel(outcome.searchesAdded, 'saved search', 'saved searches')} added`);
      }
      const warnings = [...outcome.warnings];
      if (outcome.documentsSkipped > 0 || outcome.workspacesSkipped > 0) {
        warnings.push('Existing items with the same id were kept.');
      }
      setPreview(null);
      refreshFromStorage();
      setNotice(
        warnings.length > 0
          ? { tone: 'warning', text: `Restore complete: ${parts.join('; ')}. ${warnings.join(' ')}` }
          : { tone: 'success', text: `Restore complete: ${parts.join('; ')}.` },
      );
    } catch (error) {
      handleJobError(error, 'The backup could not be restored. Try again.');
    } finally {
      abortRef.current = null;
      setBusy(null);
      setCancelling(false);
    }
  };

  const conflictCount = preview
    ? preview.conflicts.workspaceIds.length + preview.conflicts.documentIds.length
    : 0;
  const manifest = preview?.bundle.manifest ?? null;
  const plan = planResult?.plan ?? null;

  const strategyHint =
    strategy === 'skip'
      ? 'Items with the same id in the backup are not imported. Your current items stay.'
      : strategy === 'copy'
        ? 'Items with the same id are imported as copies with new ids. Your current items stay.'
        : 'Items with the same id in this browser are replaced by the backup items. This overwrites saved data.';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Backup & restore"
        description="Save your local data as a ZIP file and restore it later. Backups are created and read in this browser only. Nothing is uploaded."
      />

      <div className="ui-info-panel flex items-start gap-3.5 p-4 sm:p-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700">
          <InfoIcon className="h-[18px] w-[18px]" />
        </div>
        <p className="text-[13px] leading-6 text-slate-600 sm:text-sm">
          A backup ZIP file holds workspace and document details, extracted text, chunks,
          embeddings and settings. Keep backup files in a safe place. They are not encrypted
          and they are not stored on a server.
        </p>
      </div>

      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}

      {busy && (
        <Card className="p-5 sm:p-6" role="status">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900">
                {busy.kind === 'export' ? 'Creating backup' : 'Working on the backup'}
              </p>
              <p className="mt-0.5 text-xs leading-5 text-slate-500">
                {busy.stage} · {Math.round(busy.percent)}%
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCancelJob}
              disabled={cancelling}
            >
              {cancelling ? 'Cancelling…' : 'Cancel'}
            </Button>
          </div>
          <div
            className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
            role="progressbar"
            aria-label={busy.kind === 'export' ? 'Backup export progress' : 'Backup import progress'}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(busy.percent)}
          >
            <div
              className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-indigo-400 transition-[width] duration-200"
              style={{ width: `${Math.max(2, Math.min(100, busy.percent))}%` }}
            />
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        <CardHeader
          title="Create a backup"
          description="Download a ZIP file with your data. You can export all data, one workspace or one document."
          icon={<DownloadIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-6 p-5 sm:p-6">
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
                  Full backup
                </h3>
                <p className="mt-1 max-w-2xl text-[13px] leading-5 text-slate-600">
                  All workspaces, documents, extracted text, chunks, embeddings, settings,
                  saved findings and search history.
                </p>
                <p className="mt-1.5 text-xs text-slate-500">
                  {countLabel(workspaces.length, 'workspace', 'workspaces')} ·{' '}
                  {countLabel(documents.length, 'document', 'documents')} in this browser
                </p>
              </div>
              <Button onClick={() => void handleExport('full', null)} disabled={busy !== null}>
                <DownloadIcon className="h-4 w-4" />
                Download full backup
              </Button>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 sm:p-5">
              <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
                One workspace
              </h3>
              <p className="mt-1 text-[13px] leading-5 text-slate-600">
                The workspace with all its documents, text, chunks and embeddings.
              </p>
              {workspaces.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500" role="status">
                  No workspaces are saved in this browser.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  <Field label="Workspace" htmlFor="backup-workspace">
                    <Select
                      id="backup-workspace"
                      value={activeWorkspaceId}
                      disabled={busy !== null}
                      onChange={(event) => setWorkspaceId(event.target.value)}
                    >
                      {workspaces.map((workspace) => (
                        <option key={workspace.id} value={workspace.id}>
                          {workspace.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button
                    variant="secondary"
                    onClick={() => void handleExport('workspace', activeWorkspaceId)}
                    disabled={busy !== null || !activeWorkspaceId}
                  >
                    <DownloadIcon className="h-4 w-4" />
                    Download workspace backup
                  </Button>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 sm:p-5">
              <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
                One document
              </h3>
              <p className="mt-1 text-[13px] leading-5 text-slate-600">
                The document details with its saved text, chunks and embeddings.
              </p>
              {documents.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500" role="status">
                  No documents are saved in this browser.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  <Field label="Document" htmlFor="backup-document">
                    <Select
                      id="backup-document"
                      value={activeDocumentId}
                      disabled={busy !== null}
                      onChange={(event) => setDocumentId(event.target.value)}
                    >
                      {documents.map((document) => (
                        <option key={document.id} value={document.id}>
                          {document.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button
                    variant="secondary"
                    onClick={() => void handleExport('document', activeDocumentId)}
                    disabled={busy !== null || !activeDocumentId}
                  >
                    <DownloadIcon className="h-4 w-4" />
                    Download document backup
                  </Button>
                </div>
              )}
            </div>
          </div>

          <p className="flex items-start gap-2.5 text-xs leading-5 text-slate-500">
            <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
            Backups stay on this device. The app does not upload backup files to a server.
            The export stops with an error when a saved record is incomplete or damaged.
          </p>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Restore from a backup"
          description="Choose a LocalRAG backup ZIP file. The app checks every record before it changes your data."
          icon={<UploadIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-5 p-5 sm:p-6">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label="Backup ZIP file"
            onChange={(event) => void handleFileChange(event)}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy !== null}
            >
              <UploadIcon className="h-4 w-4" />
              Choose backup file
            </Button>
            {preview && (
              <span className="text-[13px] text-slate-600">
                {preview.fileName} · {formatFileSize(preview.fileSize)}
              </span>
            )}
          </div>

          {preview && manifest && (
            <div className="space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="indigo">{SCOPE_LABEL[manifest.scope]}</Badge>
                    <span className="text-xs text-slate-500">
                      Made {formatDateTime(manifest.exportedAt)}
                    </span>
                  </div>
                  <h3 className="mt-1.5 break-words text-sm font-semibold text-slate-900">
                    {manifest.scope === 'full'
                      ? 'All local data'
                      : `${manifest.scope === 'workspace' ? 'Workspace' : 'Document'}: ${manifest.scopeName ?? manifest.scopeId ?? 'Unknown'}`}
                  </h3>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Workspaces', manifest.counts.workspaces],
                  ['Documents', manifest.counts.documents],
                  ['Chunks', manifest.counts.chunks],
                  ['Embeddings', manifest.counts.embeddings],
                  ...(manifest.scope === 'full'
                    ? ([
                        ['Saved findings', manifest.counts.findings],
                        ['Saved searches', manifest.counts.searchHistory],
                      ] as const)
                    : []),
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="rounded-xl border border-slate-200/70 bg-[var(--surface)] px-3.5 py-3"
                  >
                    <dt className="text-xs font-medium text-slate-500">{label}</dt>
                    <dd className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>

              {manifest.counts.texts < manifest.counts.documents && (
                <Notice tone="info">
                  {countLabel(
                    manifest.counts.documents - manifest.counts.texts,
                    'document has',
                    'documents have',
                  )}{' '}
                  no saved text in this backup. Only their details are included.
                </Notice>
              )}

              {manifest.notes.length > 0 && (
                <Notice tone="warning">
                  <ul className="list-disc space-y-1 pl-4">
                    {manifest.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </Notice>
              )}

              {conflictCount > 0 ? (
                <div className="space-y-3">
                  <Notice tone="warning">
                    <p>
                      {countLabel(
                        preview.conflicts.workspaceIds.length,
                        'workspace',
                        'workspaces',
                      )}{' '}
                      and{' '}
                      {countLabel(preview.conflicts.documentIds.length, 'document', 'documents')}{' '}
                      in this backup have the same id as items in this browser. Choose how to
                      handle them.
                    </p>
                  </Notice>
                  <Field
                    label="When an item with the same id exists"
                    htmlFor="conflict-strategy"
                    hint={strategyHint}
                  >
                    <Select
                      id="conflict-strategy"
                      value={strategy}
                      disabled={busy !== null}
                      onChange={(event) =>
                        setStrategy(event.target.value as ConflictStrategy)
                      }
                    >
                      <option value="skip">Keep my current items (skip duplicates)</option>
                      <option value="copy">Import as copies with new ids</option>
                      <option value="replace">Replace my current items with the backup</option>
                    </Select>
                  </Field>
                </div>
              ) : (
                <Notice tone="success">
                  No items in this backup have the same id as items in this browser. All
                  backup items will be added.
                </Notice>
              )}

              {planResult?.error && <Notice tone="error">{planResult.error}</Notice>}

              <div className="flex flex-wrap justify-end gap-2.5">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setPreview(null);
                    setConfirmOpen(false);
                    setNotice(null);
                  }}
                  disabled={busy !== null}
                >
                  Remove file
                </Button>
                <Button
                  onClick={() => setConfirmOpen(true)}
                  disabled={busy !== null || !plan}
                >
                  <UploadIcon className="h-4 w-4" />
                  Restore backup
                </Button>
              </div>
            </div>
          )}

          {!preview && (
            <p className="text-[13px] leading-5 text-slate-500">
              The app checks the complete backup before import. A damaged or incomplete file
              is rejected with a clear message. Your saved data does not change.
            </p>
          )}
        </div>
      </Card>

      <Modal
        open={confirmOpen && preview !== null && plan !== null}
        title="Restore this backup?"
        description={
          manifest
            ? `${preview?.fileName ?? 'Backup'}, made ${formatDateTime(manifest.exportedAt)}`
            : 'Check the details before restore.'
        }
        onClose={() => {
          if (busy === null) setConfirmOpen(false);
        }}
      >
        {preview && plan && (
          <div className="space-y-4">
            <ul className="space-y-2 text-sm leading-6 text-slate-700">
              <li>
                Workspaces: {plan.workspaces.filter((item) => item.action === 'add').length}{' '}
                added, {plan.workspaces.filter((item) => item.action === 'replace').length}{' '}
                replaced, {plan.workspaces.filter((item) => item.action === 'skip').length}{' '}
                skipped.
              </li>
              <li>
                Documents: {plan.documents.filter((item) => item.action === 'add').length}{' '}
                added, {plan.documents.filter((item) => item.action === 'replace').length}{' '}
                replaced, {plan.documents.filter((item) => item.action === 'skip').length}{' '}
                skipped.
              </li>
              <li>
                Saved content:{' '}
                {plan.documents
                  .filter((item) => item.action !== 'skip')
                  .reduce((sum, item) => sum + item.chunks.length, 0)}{' '}
                chunks and{' '}
                {plan.documents
                  .filter((item) => item.action !== 'skip')
                  .reduce((sum, item) => sum + item.embeddings.length, 0)}{' '}
                embeddings.
              </li>
              {preview.bundle.manifest.scope === 'full' && (
                <li>
                  Adds up to {manifest?.counts.findings ?? 0} saved findings and{' '}
                  {manifest?.counts.searchHistory ?? 0} saved searches that are not in this
                  browser yet.
                </li>
              )}
            </ul>

            {plan.workspaces.some((item) => item.action === 'replace') ||
            plan.documents.some((item) => item.action === 'replace') ? (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-6 text-red-800">
                {plan.workspaces.filter((item) => item.action === 'replace').length > 0 && (
                  <>
                    {countLabel(
                      plan.workspaces.filter((item) => item.action === 'replace').length,
                      'existing workspace',
                      'existing workspaces',
                    )}{' '}
                    and their details will be replaced.{' '}
                  </>
                )}
                {plan.documents.filter((item) => item.action === 'replace').length > 0 && (
                  <>
                    {countLabel(
                      plan.documents.filter((item) => item.action === 'replace').length,
                      'existing document',
                      'existing documents',
                    )}{' '}
                    and their saved text, chunks and embeddings will be replaced.
                  </>
                )}{' '}
                This cannot be undone.
              </div>
            ) : (
              <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-600">
                No existing items in this browser will be overwritten.
              </p>
            )}

            <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                onClick={() => setConfirmOpen(false)}
                disabled={busy !== null}
              >
                Cancel
              </Button>
              <Button
                variant={
                  plan.workspaces.some((item) => item.action === 'replace') ||
                  plan.documents.some((item) => item.action === 'replace')
                    ? 'danger'
                    : 'primary'
                }
                onClick={() => void handleRestore()}
                disabled={busy !== null}
              >
                <UploadIcon className="h-4 w-4" />
                Restore backup
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Card className="overflow-hidden">
        <CardHeader
          title="How restore protects your data"
          icon={<DatabaseIcon className="h-[18px] w-[18px]" />}
        />
        <div className="p-5 sm:p-6">
          <ul className="space-y-3 text-[13px] leading-6 text-slate-600">
            {[
              'The app checks the ZIP file, the manifest and every saved record before import. A damaged or incomplete backup is rejected with a clear message.',
              'A backup works in this browser only. The app makes no network request for export or import.',
              'The app always asks for confirmation before a restore. Existing items are overwritten only when you choose the replace option.',
              'If saving restored content fails, the document list is rolled back. Saved data in this browser then stays as it was.',
              'Backups are not encrypted. Anyone who can open the file can read your documents and text.',
            ].map((item) => (
              <li key={item} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400"
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </Card>
    </div>
  );
}
