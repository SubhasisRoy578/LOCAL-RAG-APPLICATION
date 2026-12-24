import type { DocumentFile, FileKind, Settings, Workspace } from '@/types';

const KEYS = {
  workspaces: 'localrag.workspaces',
  documents: 'localrag.documents',
  settings: 'localrag.settings',
} as const;

const STORAGE_PREFIX = 'localrag.';
const BACKUP_SUFFIX = '.backup';
const FILE_KINDS: FileKind[] = ['pdf', 'txt', 'md'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

function nonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

/** Keep a copy of damaged saved data before the app replaces it. */
function backupRaw(key: string, raw: string): void {
  try {
    localStorage.setItem(`${key}${BACKUP_SUFFIX}`, raw);
  } catch {
    // If the browser is full, the app still opens with clean data.
  }
}

interface StoredJson {
  value: unknown;
  raw: string | null;
  corrupt: boolean;
}

function readStoredJson(key: string): StoredJson {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return { value: null, raw: null, corrupt: false };
  }
  if (raw === null) return { value: null, raw: null, corrupt: false };
  try {
    return { value: JSON.parse(raw) as unknown, raw, corrupt: false };
  } catch {
    backupRaw(key, raw);
    return { value: null, raw, corrupt: true };
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // Storage can be full or disabled. The caller shows a warning.
    return false;
  }
}

function sanitizeWorkspace(value: unknown): Workspace | null {
  if (!isRecord(value)) return null;
  const id = cleanString(value.id, 200);
  const name = cleanString(value.name, 200);
  const createdAt = cleanString(value.createdAt, 80);
  if (!id || !name || !createdAt) return null;
  const description = typeof value.description === 'string' ? value.description.slice(0, 2000) : '';
  const workspace: Workspace = { id, name, description, createdAt };
  const updatedAt = cleanString(value.updatedAt, 80);
  if (updatedAt) workspace.updatedAt = updatedAt;
  return workspace;
}

function sanitizeDocument(value: unknown): DocumentFile | null {
  if (!isRecord(value)) return null;
  const id = cleanString(value.id, 200);
  const name = cleanString(value.name, 300);
  const workspaceId = cleanString(value.workspaceId, 200);
  const addedAt = cleanString(value.addedAt, 80);
  const size = nonNegativeNumber(value.size);
  const kind = FILE_KINDS.find((item) => item === value.kind);
  if (!id || !name || !workspaceId || !addedAt || !kind || size === null) return null;

  const document: DocumentFile = { id, name, kind, size, workspaceId, addedAt };
  if (value.status === 'ready' || value.status === 'error') document.status = value.status;
  if (typeof value.error === 'string') document.error = value.error.slice(0, 2000);
  for (const field of ['pageCount', 'chunkCount', 'charCount'] as const) {
    const number = nonNegativeNumber(value[field]);
    if (number !== null) document[field] = number;
  }
  if (value.embeddingStatus === 'ready' || value.embeddingStatus === 'error') {
    document.embeddingStatus = value.embeddingStatus;
  }
  if (typeof value.embeddingError === 'string') {
    document.embeddingError = value.embeddingError.slice(0, 4000);
  }
  if (typeof value.embeddingModel === 'string') {
    document.embeddingModel = value.embeddingModel.slice(0, 200);
  }
  const dimensions = nonNegativeNumber(value.embeddingDimensions);
  if (dimensions !== null && dimensions > 0) document.embeddingDimensions = dimensions;
  const embedded = nonNegativeNumber(value.embeddedChunkCount);
  if (embedded !== null) document.embeddedChunkCount = embedded;
  if (value.embeddingBackend === 'webgpu' || value.embeddingBackend === 'wasm') {
    document.embeddingBackend = value.embeddingBackend;
  }
  return document;
}

function sanitizeList<T extends { id: string }>(
  key: string,
  value: unknown,
  raw: string | null,
  sanitize: (item: unknown) => T | null,
): T[] {
  if (value === null) return [];
  if (!Array.isArray(value)) {
    if (raw !== null) backupRaw(key, raw);
    return [];
  }
  const seen = new Set<string>();
  const result: T[] = [];
  let dropped = 0;
  for (const item of value) {
    const clean = sanitize(item);
    if (!clean || seen.has(clean.id)) {
      dropped += 1;
      continue;
    }
    seen.add(clean.id);
    result.push(clean);
  }
  if (dropped > 0 && raw !== null) backupRaw(key, raw);
  return result;
}

export function loadWorkspaces(): Workspace[] {
  const stored = readStoredJson(KEYS.workspaces);
  if (stored.corrupt) return [];
  return sanitizeList(KEYS.workspaces, stored.value, stored.raw, sanitizeWorkspace);
}

export function saveWorkspaces(workspaces: Workspace[]): boolean {
  return writeJson(KEYS.workspaces, workspaces);
}

export function loadDocuments(): DocumentFile[] {
  const stored = readStoredJson(KEYS.documents);
  if (stored.corrupt) return [];
  return sanitizeList(KEYS.documents, stored.value, stored.raw, sanitizeDocument);
}

export function saveDocuments(documents: DocumentFile[]): boolean {
  return writeJson(KEYS.documents, documents);
}

const DEFAULT_SETTINGS: Settings = { defaultWorkspaceId: null };

export function loadSettings(): Settings {
  const stored = readStoredJson(KEYS.settings);
  if (stored.corrupt || stored.value === null) return { ...DEFAULT_SETTINGS };
  if (!isRecord(stored.value)) {
    if (stored.raw !== null) backupRaw(KEYS.settings, stored.raw);
    return { ...DEFAULT_SETTINGS };
  }
  const rawId = stored.value.defaultWorkspaceId;
  if (rawId !== undefined && rawId !== null && typeof rawId !== 'string') {
    if (stored.raw !== null) backupRaw(KEYS.settings, stored.raw);
    return { ...DEFAULT_SETTINGS };
  }
  const defaultWorkspaceId = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null;
  return { defaultWorkspaceId };
}

export function saveSettings(settings: Settings): boolean {
  return writeJson(KEYS.settings, settings);
}

export interface RecoveryBackupInfo {
  key: string;
  label: string;
  bytes: number;
}

const BACKUP_LABELS: Record<string, string> = {
  'localrag.documents': 'Document list',
  'localrag.workspaces': 'Workspace list',
  'localrag.settings': 'Settings',
  'localrag.searchHistory': 'Search history',
  'localrag.findings': 'Saved findings',
  'localrag.analytics': 'Analytics activity',
};

function backupLabel(key: string): string {
  const original = key.slice(0, -BACKUP_SUFFIX.length);
  return BACKUP_LABELS[original] ?? original.replace(STORAGE_PREFIX, '');
}

/** Copies of damaged saved records that the app kept before resetting them. */
export function getRecoveryBackups(): RecoveryBackupInfo[] {
  const backups: RecoveryBackupInfo[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(STORAGE_PREFIX) || !key.endsWith(BACKUP_SUFFIX)) continue;
      let bytes = 0;
      try {
        bytes = new TextEncoder().encode(localStorage.getItem(key) ?? '').length;
      } catch {
        bytes = 0;
      }
      backups.push({ key, label: backupLabel(key), bytes });
    }
  } catch {
    return [];
  }
  return backups.sort((a, b) => a.label.localeCompare(b.label));
}

/** Remove backup copies of damaged records. Current app data stays. */
export function deleteRecoveryBackups(): boolean {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(STORAGE_PREFIX) && key.endsWith(BACKUP_SUFFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Remove every LocalRAG metadata key, including search history and backups. */
export function clearAllData(): boolean {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
