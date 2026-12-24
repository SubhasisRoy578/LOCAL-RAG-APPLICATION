import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { DocumentFile, DocumentStatus, FileKind, Settings, Workspace } from '@/types';
import * as storage from '@/lib/storage';
import { clearAllContent, deleteDocumentContent, renameDocumentContent } from '@/lib/db';
import { describeStorageError } from '@/lib/storageErrors';

interface NewDocument {
  name: string;
  kind: FileKind;
  size: number;
  workspaceId: string;
  status?: DocumentStatus;
  error?: string;
  pageCount?: number;
  chunkCount?: number;
  charCount?: number;
}

interface ClearAllResult {
  ok: boolean;
  error?: string;
}

interface AppContextValue {
  workspaces: Workspace[];
  documents: DocumentFile[];
  settings: Settings;
  /** True when browser storage refused the last metadata save. */
  storageWriteError: boolean;
  addWorkspace: (name: string, description: string) => Workspace;
  updateWorkspace: (
    id: string,
    patch: Partial<Pick<Workspace, 'name' | 'description'>>,
  ) => void;
  removeWorkspace: (id: string) => Promise<{ failedIds: string[] }>;
  addDocuments: (files: NewDocument[]) => DocumentFile[];
  removeDocument: (id: string) => void;
  removeDocuments: (ids: string[]) => Promise<{ failedIds: string[] }>;
  renameDocument: (id: string, name: string) => Promise<void>;
  updateDocument: (id: string, patch: Partial<Omit<DocumentFile, 'id'>>) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  clearAll: () => Promise<ClearAllResult>;
  /** Read saved workspaces, documents and settings again after a restore. */
  refreshFromStorage: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function ignoreStorageError(): void {
  // The document list is still updated in memory if local storage fails.
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => storage.loadWorkspaces());
  const [documents, setDocuments] = useState<DocumentFile[]>(() => storage.loadDocuments());
  const [settings, setSettings] = useState<Settings>(() => storage.loadSettings());
  const [storageFailures, setStorageFailures] = useState({
    workspaces: false,
    documents: false,
    settings: false,
  });
  const storageWriteError = storageFailures.workspaces || storageFailures.documents || storageFailures.settings;

  useEffect(() => {
    const ok = storage.saveWorkspaces(workspaces);
    setStorageFailures((prev) => (prev.workspaces === !ok ? prev : { ...prev, workspaces: !ok }));
  }, [workspaces]);

  useEffect(() => {
    const ok = storage.saveDocuments(documents);
    setStorageFailures((prev) => (prev.documents === !ok ? prev : { ...prev, documents: !ok }));
  }, [documents]);

  useEffect(() => {
    const ok = storage.saveSettings(settings);
    setStorageFailures((prev) => (prev.settings === !ok ? prev : { ...prev, settings: !ok }));
  }, [settings]);

  const addWorkspace = useCallback((name: string, description: string) => {
    const workspace: Workspace = {
      id: createId(),
      name: name.trim(),
      description: description.trim(),
      createdAt: new Date().toISOString(),
    };
    setWorkspaces((prev) => [workspace, ...prev]);
    return workspace;
  }, []);

  const updateWorkspace = useCallback(
    (id: string, patch: Partial<Pick<Workspace, 'name' | 'description'>>) => {
      setWorkspaces((prev) =>
        prev.map((workspace) =>
          workspace.id === id
            ? {
                ...workspace,
                name: patch.name !== undefined ? patch.name.trim() : workspace.name,
                description:
                  patch.description !== undefined
                    ? patch.description.trim()
                    : workspace.description,
                updatedAt: new Date().toISOString(),
              }
            : workspace,
        ),
      );
    },
    [],
  );

  const removeWorkspace = useCallback(
    async (id: string) => {
      const removedIds = documents
        .filter((doc) => doc.workspaceId === id)
        .map((doc) => doc.id);
      const results = await Promise.allSettled(
        removedIds.map((documentId) => deleteDocumentContent(documentId)),
      );
      const deletedIds = new Set<string>();
      const failedIds: string[] = [];
      results.forEach((result, index) => {
        const documentId = removedIds[index];
        if (result.status === 'fulfilled') deletedIds.add(documentId);
        else failedIds.push(documentId);
      });

      if (deletedIds.size > 0) {
        setDocuments((prev) => prev.filter((doc) => !deletedIds.has(doc.id)));
      }
      if (failedIds.length === 0) {
        setWorkspaces((prev) => prev.filter((workspace) => workspace.id !== id));
        setSettings((prev) =>
          prev.defaultWorkspaceId === id ? { ...prev, defaultWorkspaceId: null } : prev,
        );
      }
      return { failedIds };
    },
    [documents],
  );

  const addDocuments = useCallback((files: NewDocument[]) => {
    const now = new Date().toISOString();
    const added: DocumentFile[] = files.map((file) => ({
      id: createId(),
      name: file.name,
      kind: file.kind,
      size: file.size,
      workspaceId: file.workspaceId,
      addedAt: now,
      status: file.status ?? 'ready',
      error: file.error,
      pageCount: file.pageCount,
      chunkCount: file.chunkCount,
      charCount: file.charCount,
    }));
    setDocuments((prev) => [...added, ...prev]);
    return added;
  }, []);

  const removeDocuments = useCallback(async (ids: string[]) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return { failedIds: [] };
    // Delete stored content first. Documents stay in the list when cleanup fails,
    // so the user can try again and no hidden data is left behind.
    const results = await Promise.allSettled(
      uniqueIds.map((id) => deleteDocumentContent(id)),
    );
    const deletedIds = new Set<string>();
    const failedIds: string[] = [];
    results.forEach((result, index) => {
      const id = uniqueIds[index];
      if (result.status === 'fulfilled') deletedIds.add(id);
      else failedIds.push(id);
    });
    if (deletedIds.size > 0) {
      setDocuments((prev) => prev.filter((doc) => !deletedIds.has(doc.id)));
    }
    return { failedIds };
  }, []);

  // Used only to undo a document whose content transaction failed to save.
  const removeDocument = useCallback(
    (id: string) => {
      setDocuments((prev) => prev.filter((doc) => doc.id !== id));
      void deleteDocumentContent(id).catch(ignoreStorageError);
    },
    [],
  );

  const renameDocument = useCallback(async (id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Enter a document name.');
    await renameDocumentContent(id, trimmed);
    setDocuments((prev) =>
      prev.map((doc) => (doc.id === id ? { ...doc, name: trimmed } : doc)),
    );
  }, []);

  const updateDocument = useCallback(
    (id: string, patch: Partial<Omit<DocumentFile, 'id'>>) => {
      setDocuments((prev) =>
        prev.map((doc) => (doc.id === id ? { ...doc, ...patch } : doc)),
      );
    },
    [],
  );

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const clearAll = useCallback(async (): Promise<ClearAllResult> => {
    try {
      await clearAllContent();
    } catch (error) {
      return {
        ok: false,
        error: describeStorageError(
          error,
          'Saved document data could not be cleared from this browser. Try again.',
        ),
      };
    }
    const clearedMetadata = storage.clearAllData();
    setWorkspaces([]);
    setDocuments([]);
    setSettings({ defaultWorkspaceId: null });
    if (!clearedMetadata) {
      setStorageFailures({ workspaces: true, documents: true, settings: true });
      return {
        ok: false,
        error:
          'Document data was cleared, but saved settings or history could not be removed from this browser. Clear site data in the browser to remove them.',
      };
    }
    setStorageFailures({ workspaces: false, documents: false, settings: false });
    return { ok: true };
  }, []);

  const refreshFromStorage = useCallback(() => {
    setWorkspaces(storage.loadWorkspaces());
    setDocuments(storage.loadDocuments());
    setSettings(storage.loadSettings());
    setStorageFailures({ workspaces: false, documents: false, settings: false });
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      workspaces,
      documents,
      settings,
      storageWriteError,
      addWorkspace,
      updateWorkspace,
      removeWorkspace,
      addDocuments,
      removeDocument,
      removeDocuments,
      renameDocument,
      updateDocument,
      updateSettings,
      clearAll,
      refreshFromStorage,
    }),
    [
      workspaces,
      documents,
      settings,
      storageWriteError,
      addWorkspace,
      updateWorkspace,
      removeWorkspace,
      addDocuments,
      removeDocument,
      removeDocuments,
      renameDocument,
      updateDocument,
      updateSettings,
      clearAll,
      refreshFromStorage,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return context;
}
