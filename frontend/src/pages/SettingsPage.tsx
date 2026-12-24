import { useCallback, useEffect, useRef, useState } from 'react';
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
  RefreshIcon,
  SettingsIcon,
  ShieldIcon,
} from '@/components/icons';
import { useApp } from '@/context/AppContext';
import { AnswerCancelledError } from '@/lib/answer';
import {
  ANSWER_MODEL_ID,
  ANSWER_MODEL_NAME,
} from '@/lib/answerConfig';
import {
  LocalAnswerError,
  localAnswerClient,
} from '@/lib/answerModel';
import {
  EMBEDDING_MODEL_ID,
  EMBEDDING_MODEL_NAME,
} from '@/lib/embeddingConfig';
import {
  EmbeddingCancelledError,
  EmbeddingError,
  embeddingClient,
  type EmbeddingProgress,
} from '@/lib/embeddings';
import {
  MODEL_CACHE_CHANGED_EVENT,
  deleteModelCache,
  getModelCacheStatus,
  modelStateLabel,
  notifyModelCacheChanged,
  type ModelCacheStatus,
} from '@/lib/modelStatus';
import {
  deleteRecoveryBackups,
  getRecoveryBackups,
  type RecoveryBackupInfo,
} from '@/lib/storage';
import {
  applyUpdate,
  checkForUpdate,
  promptInstall,
} from '@/lib/pwa';
import { formatStorageSize } from '@/lib/storageUsage';
import { useTheme, type ThemePreference } from '@/lib/theme';
import { usePwa } from '@/lib/usePwa';

type DownloadModel = 'embedding' | 'answer';

interface DownloadJob {
  model: DownloadModel;
  stage: string;
  percent: number;
}

interface DownloadResult {
  model: DownloadModel;
  tone: 'success' | 'error' | 'warning';
  message: string;
}

interface ModelSlot {
  status: ModelCacheStatus | null;
  loading: boolean;
  failed: boolean;
}

const BADGE_TONE: Record<ModelCacheStatus['state'], 'green' | 'amber' | 'slate' | 'red'> = {
  downloaded: 'green',
  partial: 'amber',
  missing: 'slate',
  unsupported: 'red',
};

function mapEmbeddingProgress(progress: EmbeddingProgress): { stage: string; percent: number } {
  switch (progress.stage) {
    case 'download':
      return { stage: progress.message, percent: progress.percent };
    case 'loading':
      return { stage: progress.message, percent: 95 };
    case 'embedding':
      return { stage: progress.message, percent: 98 };
    case 'retrying':
      return { stage: progress.message, percent: 0 };
  }
}

export function SettingsPage() {
  const { workspaces, documents, settings, updateSettings, clearAll } = useApp();
  const pwa = usePwa();
  const theme = useTheme();
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [confirmDeleteModels, setConfirmDeleteModels] = useState(false);
  const [deletingModels, setDeletingModels] = useState(false);
  const [modelDeleteResult, setModelDeleteResult] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);
  const [recoveryBackups, setRecoveryBackups] = useState<RecoveryBackupInfo[]>(() =>
    getRecoveryBackups(),
  );
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);

  const [embeddingSlot, setEmbeddingSlot] = useState<ModelSlot>({
    status: null,
    loading: true,
    failed: false,
  });
  const [answerSlot, setAnswerSlot] = useState<ModelSlot>({
    status: null,
    loading: true,
    failed: false,
  });
  const [downloadJob, setDownloadJob] = useState<DownloadJob | null>(null);
  const [downloadResult, setDownloadResult] = useState<DownloadResult | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const activeDownloadRef = useRef<DownloadModel | null>(null);

  const defaultWorkspaceId =
    settings.defaultWorkspaceId &&
    workspaces.some((workspace) => workspace.id === settings.defaultWorkspaceId)
      ? settings.defaultWorkspaceId
      : '';

  const refreshModels = useCallback(async () => {
    setEmbeddingSlot((prev) => ({ ...prev, loading: true }));
    setAnswerSlot((prev) => ({ ...prev, loading: true }));
    try {
      const status = await getModelCacheStatus(EMBEDDING_MODEL_ID, EMBEDDING_MODEL_NAME);
      setEmbeddingSlot({ status, loading: false, failed: false });
    } catch {
      setEmbeddingSlot({ status: null, loading: false, failed: true });
    }
    try {
      const status = await getModelCacheStatus(ANSWER_MODEL_ID, ANSWER_MODEL_NAME);
      setAnswerSlot({ status, loading: false, failed: false });
    } catch {
      setAnswerSlot({ status: null, loading: false, failed: true });
    }
  }, []);

  useEffect(() => {
    void refreshModels();
    const onChange = () => void refreshModels();
    window.addEventListener(MODEL_CACHE_CHANGED_EVENT, onChange);
    window.addEventListener('online', onChange);
    return () => {
      window.removeEventListener(MODEL_CACHE_CHANGED_EVENT, onChange);
      window.removeEventListener('online', onChange);
    };
  }, [refreshModels]);

  // Stop a model download that this page started when the page closes.
  useEffect(() => {
    return () => {
      if (activeDownloadRef.current === 'embedding') embeddingClient.cancel();
      if (activeDownloadRef.current === 'answer') localAnswerClient.cancel();
    };
  }, []);

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    setClearError(null);
    // Stop model work that could write data again after the clear.
    embeddingClient.cancel();
    localAnswerClient.dispose();
    const result = await clearAll();
    if (result.ok) {
      setConfirmClear(false);
      setRecoveryBackups(getRecoveryBackups());
      setRecoveryMessage(null);
    } else {
      setClearError(result.error ?? 'Local data could not be cleared from this browser. Try again.');
      setRecoveryBackups(getRecoveryBackups());
    }
    setClearing(false);
  };

  const handleDeleteRecoveryBackups = () => {
    const ok = deleteRecoveryBackups();
    setRecoveryBackups(getRecoveryBackups());
    setRecoveryMessage(
      ok
        ? 'Backup copies were deleted from this browser.'
        : 'Backup copies could not be deleted from this browser. Try again.',
    );
  };

  const handleDeleteModels = async () => {
    if (deletingModels) return;
    setDeletingModels(true);
    setModelDeleteResult(null);
    embeddingClient.cancel();
    localAnswerClient.dispose();
    const result = await deleteModelCache();
    await refreshModels();
    if (result.ok) {
      setConfirmDeleteModels(false);
      setModelDeleteResult({
        tone: 'success',
        message:
          'Downloaded model files were removed from this browser. Documents, embeddings and settings stay.',
      });
    } else {
      setModelDeleteResult({
        tone: 'error',
        message: result.error ?? 'The downloaded model files could not be removed. Try again.',
      });
    }
    setDeletingModels(false);
  };

  const startEmbeddingDownload = async () => {
    if (downloadJob || activeDownloadRef.current) return;
    activeDownloadRef.current = 'embedding';
    setDownloadResult(null);
    setDownloadJob({
      model: 'embedding',
      stage: 'Starting the embedding model download',
      percent: 0,
    });
    try {
      // Start a new worker so the app checks and saves the real model files.
      embeddingClient.dispose();
      await embeddingClient.embed(['Download the LocalRAG embedding model.'], {
        onProgress: (progress) => {
          const mapped = mapEmbeddingProgress(progress);
          setDownloadJob((prev) =>
            prev && prev.model === 'embedding'
              ? { ...prev, stage: mapped.stage, percent: mapped.percent }
              : prev,
          );
        },
      });
      notifyModelCacheChanged();
      await refreshModels();
      const saved = await getModelCacheStatus(EMBEDDING_MODEL_ID, EMBEDDING_MODEL_NAME);
      if (saved.state === 'downloaded') {
        setDownloadResult({
          model: 'embedding',
          tone: 'success',
          message:
            'Embedding model saved in this browser. Meaning search works offline now.',
        });
      } else {
        setDownloadResult({
          model: 'embedding',
          tone: 'warning',
          message:
            'The model ran in this session, but its files are not saved for offline use yet. Keep the internet on and retry the download.',
        });
      }
    } catch (error) {
      notifyModelCacheChanged();
      await refreshModels();
      if (error instanceof EmbeddingCancelledError) {
        setDownloadResult({
          model: 'embedding',
          tone: 'warning',
          message: 'The model download was cancelled. You can retry at any time.',
        });
      } else if (error instanceof EmbeddingError) {
        setDownloadResult({
          model: 'embedding',
          tone: 'error',
          message: error.message,
        });
      } else {
        setDownloadResult({
          model: 'embedding',
          tone: 'error',
          message:
            'The embedding model download was interrupted. Check your internet connection and retry.',
        });
      }
    } finally {
      activeDownloadRef.current = null;
      setDownloadJob(null);
    }
  };

  const startAnswerDownload = async () => {
    if (downloadJob || activeDownloadRef.current) return;
    activeDownloadRef.current = 'answer';
    setDownloadResult(null);
    setDownloadJob({
      model: 'answer',
      stage: 'Starting the local answer model download',
      percent: 0,
    });
    try {
      // Start a new worker so the app checks and saves the real model files.
      localAnswerClient.dispose();
      await localAnswerClient.generate({
        question: 'Download the model',
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        maxNewTokens: 16,
        onProgress: (progress) => {
          setDownloadJob((prev) =>
            prev && prev.model === 'answer'
              ? {
                  ...prev,
                  stage: progress.stage,
                  percent: Math.max(0, Math.min(100, progress.percent)),
                }
              : prev,
          );
        },
      });
      localAnswerClient.dispose();
      notifyModelCacheChanged();
      await refreshModels();
      const saved = await getModelCacheStatus(ANSWER_MODEL_ID, ANSWER_MODEL_NAME);
      if (saved.state === 'downloaded') {
        setDownloadResult({
          model: 'answer',
          tone: 'success',
          message:
            'Local answer model saved in this browser. The model can write answers offline now.',
        });
      } else {
        setDownloadResult({
          model: 'answer',
          tone: 'warning',
          message:
            'The model ran in this session, but its files are not saved for offline use yet. Keep the internet on and retry the download.',
        });
      }
    } catch (error) {
      localAnswerClient.dispose();
      notifyModelCacheChanged();
      await refreshModels();
      if (error instanceof AnswerCancelledError) {
        setDownloadResult({
          model: 'answer',
          tone: 'warning',
          message: 'The model download was cancelled. You can retry at any time.',
        });
      } else if (error instanceof LocalAnswerError) {
        setDownloadResult({
          model: 'answer',
          tone: 'error',
          message: error.message,
        });
      } else {
        setDownloadResult({
          model: 'answer',
          tone: 'error',
          message:
            'The local answer model download was interrupted. Check your internet connection and retry.',
        });
      }
    } finally {
      activeDownloadRef.current = null;
      setDownloadJob(null);
    }
  };

  const cancelDownload = () => {
    if (activeDownloadRef.current === 'embedding') embeddingClient.cancel();
    if (activeDownloadRef.current === 'answer') localAnswerClient.cancel();
  };

  const handleCheckUpdate = async () => {
    setUpdateMessage(null);
    const result = await checkForUpdate();
    if (result === 'update') {
      setUpdateMessage('A new version is ready. Use Reload to update.');
    } else if (result === 'current') {
      setUpdateMessage('You have the latest version of LocalRAG.');
    } else if (result === 'offline') {
      setUpdateMessage('You are offline. Connect to the internet to check for updates.');
    } else {
      setUpdateMessage(
        'Update checks are not available in this browser. Reload the page to get the newest version.',
      );
    }
  };

  const handleInstall = async () => {
    setInstallMessage(null);
    const outcome = await promptInstall();
    if (outcome === 'accepted') {
      setInstallMessage('LocalRAG was installed on this device.');
    } else if (outcome === 'dismissed') {
      setInstallMessage('Installation was cancelled. You can install it later.');
    } else {
      setInstallMessage(
        'The install prompt is not available now. Use the browser install button or menu.',
      );
    }
  };

  const renderModelRow = (
    slot: ModelSlot,
    model: DownloadModel,
    title: string,
    description: string,
    onDownload: () => void,
  ) => {
    const status = slot.status;
    const job = downloadJob?.model === model ? downloadJob : null;
    const result = downloadResult?.model === model ? downloadResult : null;
    const state = status?.state ?? 'missing';
    const busy = downloadJob !== null;
    const needsRetry = state === 'partial' || result?.tone === 'error';
    const actionLabel = needsRetry ? 'Retry download' : 'Download model';
    const badgeTone = slot.failed ? 'red' : BADGE_TONE[state];

    return (
      <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 transition-colors hover:border-slate-300 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold tracking-[-0.01em] text-slate-900">
                {title}
              </h3>
              {slot.loading && !status ? (
                <Badge>Checking saved files</Badge>
              ) : slot.failed ? (
                <Badge tone="red">Status unavailable</Badge>
              ) : (
                <Badge tone={badgeTone}>{modelStateLabel(state)}</Badge>
              )}
            </div>
            <p className="mt-1 text-[13px] leading-5 text-slate-600">{description}</p>
            {status && !slot.loading && (
              <p className="mt-1.5 text-xs leading-5 text-slate-500">
                {status.state === 'downloaded' &&
                  `Saved files: ${status.cachedFiles.length} · ${formatStorageSize(status.bytes)}`}
                {status.state === 'partial' &&
                  `Incomplete download. Missing: ${status.missingFiles.join(', ')}.`}
                {status.state === 'missing' &&
                  'No model files are saved in this browser. The model needs the internet once.'}
                {status.state === 'unsupported' &&
                  'This browser does not give access to the model cache.'}
              </p>
            )}
          </div>
          <div className="shrink-0">
            {state !== 'downloaded' && (
              <Button
                variant={needsRetry ? 'primary' : 'secondary'}
                size="sm"
                onClick={onDownload}
                disabled={busy || !pwa.online}
              >
                <DownloadIcon className="h-4 w-4" />
                {actionLabel}
              </Button>
            )}
          </div>
        </div>

        {!pwa.online && state !== 'downloaded' && !job && (
          <p className="mt-2 text-xs text-amber-700">
            Connect to the internet to download this model.
          </p>
        )}

        {job && (
          <div className="mt-3 space-y-1.5" role="status">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span>
                {job.stage} · {Math.round(job.percent)}%
              </span>
              <Button variant="ghost" size="sm" onClick={cancelDownload}>
                Cancel
              </Button>
            </div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
              role="progressbar"
              aria-label={`${title} download progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(job.percent)}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-indigo-400 transition-[width] duration-200"
                style={{ width: `${Math.max(2, Math.min(100, job.percent))}%` }}
              />
            </div>
          </div>
        )}

        {result && !job && (
          <p
            role={result.tone === 'error' ? 'alert' : 'status'}
            className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs leading-5 ${
              result.tone === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : result.tone === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
            }`}
          >
            {result.message}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Manage local preferences, offline app support and saved data."
      />

      <Card className="overflow-hidden">
        <CardHeader
          title="App and offline use"
          description="LocalRAG saves its app files in this browser so you can open it without the internet."
          icon={<RefreshIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-5 p-5 sm:p-6">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
              <dt className="text-[13px] font-medium text-slate-500">Connection</dt>
              <dd className="mt-1.5 text-[15px] font-semibold text-slate-900">
                {pwa.online ? 'Online' : 'Offline'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
              <dt className="text-[13px] font-medium text-slate-500">App files for offline use</dt>
              <dd className="mt-1.5 text-[15px] font-semibold text-slate-900">
                {!pwa.offlineSupported
                  ? 'Not supported in this browser'
                  : pwa.offlineReady
                    ? 'Saved in this browser'
                    : 'Not ready yet'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
              <dt className="text-[13px] font-medium text-slate-500">Installed app</dt>
              <dd className="mt-1.5 text-[15px] font-semibold text-slate-900">
                {pwa.standalone ? 'Running as an installed app' : 'Running in the browser'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
              <dt className="text-[13px] font-medium text-slate-500">Storage protection</dt>
              <dd className="mt-1.5 text-[15px] font-semibold text-slate-900">
                {!pwa.persistentStorageSupported
                  ? 'Not supported in this browser'
                  : pwa.persisted === true
                    ? 'Persistent storage granted'
                    : pwa.persisted === false
                      ? 'Best effort storage'
                      : 'Checking'}
              </dd>
            </div>
          </dl>

          <p className="text-xs leading-5 text-slate-500">
            An app update never removes your workspaces, documents, embeddings or settings.
            Your documents stay in this browser and are not uploaded.
          </p>

          {pwa.updateReady ? (
            <Notice
              tone="info"
              role="status"
              action={
                <Button size="sm" onClick={applyUpdate}>
                  Reload to update
                </Button>
              }
            >
              A new version of LocalRAG is ready. Your saved data stays.
            </Notice>
          ) : null}

          <div className="flex flex-wrap items-center gap-2.5">
            {pwa.installAvailable && (
              <Button variant="secondary" onClick={() => void handleInstall()}>
                <DownloadIcon className="h-4 w-4" />
                Install app
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => void handleCheckUpdate()}
              disabled={pwa.updateChecking}
            >
              <RefreshIcon className="h-4 w-4" />
              {pwa.updateChecking ? 'Checking for updates…' : 'Check for updates'}
            </Button>
          </div>

          {installMessage && (
            <p role="status" className="text-sm leading-6 text-slate-600">
              {installMessage}
            </p>
          )}
          {updateMessage && (
            <p role="status" className="text-sm leading-6 text-slate-600">
              {updateMessage}
            </p>
          )}
          {!pwa.installAvailable && !pwa.standalone && (
            <p className="text-xs text-slate-500">
              To install LocalRAG, use the install button in the browser address bar or the
              browser menu. The app can also be installed when the browser offers its own
              install prompt.
            </p>
          )}
          {!pwa.offlineSupported ? (
            <p className="text-xs leading-5 text-slate-500">
              This browser does not support offline app files. The app still works while
              online. Your saved documents stay in this browser.
            </p>
          ) : !pwa.offlineReady ? (
            <p className="text-xs text-slate-500">
              Reload this page once while online. The browser then saves the app files for
              offline use.
            </p>
          ) : null}
          {!pwa.persistentStorageSupported && (
            <p className="text-xs leading-5 text-slate-500">
              This browser does not offer storage protection. Your data stays until you or
              the browser clears this site's storage.
            </p>
          )}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Offline models"
          description="Search by meaning and local AI answers need model files. Only model files are downloaded. Your documents and questions stay in this browser."
          icon={<DownloadIcon className="h-[18px] w-[18px]" />}
          action={
            <Button variant="ghost" size="sm" onClick={() => void refreshModels()}>
              <RefreshIcon className="h-4 w-4" />
              Refresh status
            </Button>
          }
        />
        <div className="space-y-4 p-5 sm:p-6">
          {renderModelRow(
            embeddingSlot,
            'embedding',
            `Embedding model (${EMBEDDING_MODEL_NAME})`,
            'Needed to search by meaning and to create document embeddings. Without it, keyword search still works offline.',
            () => void startEmbeddingDownload(),
          )}
          {renderModelRow(
            answerSlot,
            'answer',
            `Local answer model (${ANSWER_MODEL_NAME})`,
            'Optional. It writes answers from your documents. Quoted answers work offline without it.',
            () => void startAnswerDownload(),
          )}
          <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[13px] leading-5 text-slate-500">
              Remove the downloaded model files to free space. Documents, extracted text,
              embeddings and settings stay. Meaning search and AI answers then need a new
              download.
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                setModelDeleteResult(null);
                setConfirmDeleteModels(true);
              }}
              disabled={deletingModels || downloadJob !== null}
              className="shrink-0"
            >
              Delete downloaded model files
            </Button>
          </div>
          {modelDeleteResult && (
            <Notice tone={modelDeleteResult.tone === 'error' ? 'error' : 'success'}>
              {modelDeleteResult.message}
            </Notice>
          )}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Privacy and stored data"
          description="What stays in this browser and what can use the network."
          icon={<ShieldIcon className="h-[18px] w-[18px]" />}
        />
        <div className="p-5 sm:p-6">
          <ul className="space-y-3 text-[13px] leading-6 text-slate-600">
            {[
              'Your documents, extracted text, chunks, embeddings, questions, answers and search history stay in this browser. The app does not send them to a server.',
              'The app has no accounts and no analytics or tracking. It makes no requests to other hosts, except optional model file downloads from huggingface.co.',
              'Model files are downloaded only when you choose a download. After that, meaning search and local answers work offline.',
              'Data is saved in IndexedDB, localStorage and Cache Storage without encryption. Other users of this device or browser extensions can read it. Browser site data removal and some browser backup tools can delete it.',
              'Delete one document or workspace on its page. Use the local data control below to remove all app data, or the model control above to remove model files only.',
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

      <Card className="overflow-hidden">
        <CardHeader
          title="Local data"
          description="LocalRAG keeps data in this browser only. Extracted text, chunks and embeddings are stored in this browser too."
          icon={<DatabaseIcon className="h-[18px] w-[18px]" />}
        />
        <div className="space-y-5 p-5 sm:p-6">
          {recoveryBackups.length > 0 && (
            <Notice tone="warning" role="alert">
              <p className="font-semibold">
                Damaged saved data was found and copied to a backup before reset.
              </p>
              <p className="mt-1 text-[13px] leading-5">
                The app started with clean data. These backup copies still hold the old
                text in this browser:
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] leading-5">
                {recoveryBackups.map((backup) => (
                  <li key={backup.key}>
                    {backup.label} ({formatStorageSize(backup.bytes)})
                  </li>
                ))}
              </ul>
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                onClick={handleDeleteRecoveryBackups}
              >
                Delete backup copies
              </Button>
            </Notice>
          )}
          {recoveryMessage && (
            <Notice
              tone={recoveryMessage.startsWith('Backup copies were deleted') ? 'success' : 'error'}
              role="status"
            >
              {recoveryMessage}
            </Notice>
          )}
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
              <dt className="text-[13px] font-medium text-slate-500">Workspaces stored</dt>
              <dd className="mt-1 text-2xl font-semibold tracking-[-0.02em] text-slate-900 tabular-nums">
                {workspaces.length}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-4">
              <dt className="text-[13px] font-medium text-slate-500">Documents stored</dt>
              <dd className="mt-1 text-2xl font-semibold tracking-[-0.02em] text-slate-900 tabular-nums">
                {documents.length}
              </dd>
            </div>
          </dl>
          <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="max-w-2xl text-[13px] leading-5 text-slate-500">
              This removes all workspaces, documents, extracted text, chunks, embeddings,
              search history, settings and saved data backups from this browser.
            </p>
            <Button
              variant="danger"
              onClick={() => {
                setClearError(null);
                setConfirmClear(true);
              }}
              disabled={
                (workspaces.length === 0 &&
                  documents.length === 0 &&
                  recoveryBackups.length === 0) ||
                clearing
              }
              className="shrink-0"
            >
              Clear all local data
            </Button>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="General"
          description="Preferences are saved in this browser."
          icon={<SettingsIcon className="h-[18px] w-[18px]" />}
        />
        <div className="grid max-w-3xl gap-4 p-5 sm:grid-cols-2 sm:p-6">
          <Field
            label="Default workspace"
            htmlFor="default-workspace"
            hint={
              workspaces.length === 0
                ? 'Create a workspace first to choose a default.'
                : 'This workspace is selected first on the Documents page.'
            }
          >
            <Select
              id="default-workspace"
              value={defaultWorkspaceId}
              disabled={workspaces.length === 0}
              onChange={(event) =>
                updateSettings({ defaultWorkspaceId: event.target.value || null })
              }
            >
              <option value="">No default</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Appearance"
            htmlFor="theme-preference"
            hint="Follow your device, or keep a light or dark theme."
          >
            <Select
              id="theme-preference"
              value={theme.preference}
              onChange={(event) =>
                theme.setPreference(event.target.value as ThemePreference)
              }
            >
              <option value="system">Use device setting</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="About" icon={<InfoIcon className="h-[18px] w-[18px]" />} />
        <div className="space-y-4 p-5 text-sm leading-6 text-slate-600 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-sky-400 text-white shadow-md shadow-indigo-500/20">
              <DatabaseIcon className="h-5 w-5" />
            </div>
            <div>
              <p className="font-semibold text-slate-900">LocalRAG</p>
              <p className="text-xs text-slate-500">Version 0.1.0</p>
            </div>
          </div>
          <p className="max-w-3xl">
            A local workspace for documents. This version has no backend and no accounts.
            There is no analytics or tracking. Optional model files download from Hugging
            Face when you start a model download.
          </p>
        </div>
      </Card>

      <Modal
        open={confirmClear}
        title="Clear all local data?"
        description="This action cannot be undone."
        onClose={() => {
          if (!clearing) setConfirmClear(false);
        }}
      >
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-6 text-red-800">
          This removes {workspaces.length} {workspaces.length === 1 ? 'workspace' : 'workspaces'} and{' '}
          {documents.length} {documents.length === 1 ? 'document' : 'documents'} from this browser.
          It removes extracted text, chunks, embeddings, search history, settings and saved
          data backups.
        </div>
        {clearError && (
          <Notice tone="error" className="mt-3">
            {clearError}
          </Notice>
        )}
        <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={() => setConfirmClear(false)} disabled={clearing}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void handleClear()} disabled={clearing}>
            {clearing ? 'Clearing…' : 'Clear data'}
          </Button>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteModels}
        title="Delete downloaded model files?"
        description="Your documents, embeddings and settings stay in this browser."
        onClose={() => {
          if (!deletingModels) setConfirmDeleteModels(false);
        }}
      >
        <p className="text-sm leading-6 text-slate-600">
          This removes the saved embedding model and local answer model files from this
          browser. Meaning search and AI answers need a new download before they work
          again. Keyword search still works.
        </p>
        {modelDeleteResult?.tone === 'error' && (
          <Notice tone="error" className="mt-3">
            {modelDeleteResult.message}
          </Notice>
        )}
        <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={() => setConfirmDeleteModels(false)}
            disabled={deletingModels}
          >
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void handleDeleteModels()} disabled={deletingModels}>
            {deletingModels ? 'Deleting…' : 'Delete model files'}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
