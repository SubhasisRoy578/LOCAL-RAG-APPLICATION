import type {
  ChunkEmbedding,
  DocumentFile,
  DocumentText,
  SearchHistoryEntry,
  Settings,
  TextChunk,
  Workspace,
} from '@/types';
import {
  getChunkEmbeddings,
  getDocumentContent,
  restoreDocumentContents,
  type RestoredDocumentContent,
} from '@/lib/db';
import {
  MAX_FINDINGS,
  loadFindings,
  sanitizeFindings,
  saveFindings,
  type SavedFinding,
} from '@/lib/findings';
import {
  MAX_SEARCH_HISTORY,
  loadSearchHistory,
  sanitizeSearchHistory,
  saveSearchHistory,
} from '@/lib/searchHistory';
import {
  loadDocuments,
  loadSettings,
  loadWorkspaces,
  saveDocuments,
  saveSettings,
  saveWorkspaces,
} from '@/lib/storage';
import { describeStorageError } from '@/lib/storageErrors';
import { createZip, readZip, ZipError, type ZipEntry, type ZipInputEntry } from '@/lib/zip';

/** Backup file format and version. */
export const BACKUP_FORMAT = 'localrag-backup';
export const BACKUP_VERSION = 1;
export const BACKUP_MIME_TYPE = 'application/zip';
export const BACKUP_EXTENSION = '.zip';

const MANIFEST_PATH = 'manifest.json';
const WORKSPACES_PATH = 'workspaces.json';
const DOCUMENTS_PATH = 'documents.json';
const SETTINGS_PATH = 'settings.json';
const FINDINGS_PATH = 'findings.json';
const SEARCH_HISTORY_PATH = 'searchHistory.json';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

/** An error with a message that is safe to show to the user. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

/** Thrown when the user cancels an export or an import. */
export class BackupCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupCancelledError';
  }
}

export type BackupScope = 'full' | 'workspace' | 'document';

export interface BackupProgress {
  stage: string;
  done: number;
  total: number;
  percent: number;
}

export interface BackupManifestCounts {
  workspaces: number;
  documents: number;
  texts: number;
  chunks: number;
  embeddings: number;
  findings: number;
  searchHistory: number;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: number;
  app: 'LocalRAG';
  exportedAt: string;
  scope: BackupScope;
  scopeId: string | null;
  scopeName: string | null;
  counts: BackupManifestCounts;
  /** Maps each document id to its folder inside the archive. */
  documentFolders: Record<string, string>;
  notes: string[];
}

export interface BackupDocumentRecord {
  document: DocumentFile;
  text: DocumentText | null;
  chunks: TextChunk[];
  embeddings: ChunkEmbedding[];
}

export interface BackupBundle {
  manifest: BackupManifest;
  workspaces: Workspace[];
  documents: BackupDocumentRecord[];
  settings: Settings | null;
  findings: SavedFinding[];
  searchHistory: SearchHistoryEntry[];
}

export interface BackupExportOptions {
  scope: BackupScope;
  /** Workspace id or document id, depending on the scope. */
  scopeId?: string | null;
  workspaces: Workspace[];
  documents: DocumentFile[];
  settings?: Settings;
  now?: Date;
  signal?: AbortSignal;
  onProgress?: (progress: BackupProgress) => void;
}

export interface BackupExportResult {
  filename: string;
  bytes: Uint8Array;
  manifest: BackupManifest;
}

export type ConflictStrategy = 'skip' | 'copy' | 'replace';

export interface ImportConflictSummary {
  workspaceIds: string[];
  documentIds: string[];
}

export type RestoreAction = 'add' | 'replace' | 'skip';

export interface PlannedWorkspace {
  workspace: Workspace;
  originalId: string;
  action: RestoreAction;
}

export interface PlannedDocument {
  document: DocumentFile;
  text: DocumentText | null;
  chunks: TextChunk[];
  embeddings: ChunkEmbedding[];
  originalId: string;
  action: RestoreAction;
}

export interface RestorePlan {
  workspaces: PlannedWorkspace[];
  documents: PlannedDocument[];
  settings: Settings | null;
  findings: SavedFinding[];
  searchHistory: SearchHistoryEntry[];
  warnings: string[];
}

export interface RestoreOptions {
  signal?: AbortSignal;
  onProgress?: (progress: BackupProgress) => void;
  now?: Date;
}

export interface RestoreOutcome {
  workspacesAdded: number;
  workspacesReplaced: number;
  workspacesSkipped: number;
  documentsAdded: number;
  documentsReplaced: number;
  documentsSkipped: number;
  textsRestored: number;
  chunksRestored: number;
  embeddingsRestored: number;
  findingsAdded: number;
  searchesAdded: number;
  warnings: string[];
}

function fail(message: string): never {
  throw new BackupError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function encodeJson(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

interface StoredEmbeddingEntry {
  chunkId: string;
  documentId: string;
  chunkIndex: number;
  model: string;
  dimensions: number;
  createdAt: string;
}

interface StoredEmbeddingsFile {
  entries: StoredEmbeddingEntry[];
  /** Little-endian Float32 vectors, one after another, as base64 bytes. */
  vectors: string;
}

function encodeEmbeddings(embeddings: ChunkEmbedding[]): StoredEmbeddingsFile {
  let total = 0;
  for (const embedding of embeddings) total += embedding.vector.length * 4;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const embedding of embeddings) {
    for (let index = 0; index < embedding.vector.length; index += 1) {
      view.setFloat32(offset, embedding.vector[index], true);
      offset += 4;
    }
  }
  return {
    entries: embeddings.map((embedding) => ({
      chunkId: embedding.chunkId,
      documentId: embedding.documentId,
      chunkIndex: embedding.chunkIndex,
      model: embedding.model,
      dimensions: embedding.dimensions,
      createdAt: embedding.createdAt,
    })),
    vectors: bytesToBase64(bytes),
  };
}

/** Problems found in the saved content of one document. Empty means complete. */
export function documentContentProblems(
  document: DocumentFile,
  text: DocumentText | null,
  chunks: TextChunk[],
  embeddings: ChunkEmbedding[],
): string[] {
  const problems: string[] = [];
  const label = `“${document.name}”`;
  if (text) {
    if (text.documentId !== document.id) {
      problems.push(`Saved text of ${label} belongs to another document.`);
    }
    if (chunks.length === 0) {
      problems.push(`${label} has saved text but no saved chunks.`);
    }
  }
  const chunkIds = new Set<string>();
  for (const chunk of chunks) {
    if (chunk.documentId !== document.id) {
      problems.push(`A saved chunk of ${label} belongs to another document.`);
    }
    if (chunkIds.has(chunk.id)) {
      problems.push(`${label} has two saved chunks with the id ${chunk.id}.`);
    }
    chunkIds.add(chunk.id);
  }
  if (chunks.length === 0 && document.chunkCount !== undefined && document.chunkCount > 0) {
    problems.push(
      `${label} reports ${document.chunkCount} chunks, but no saved chunks were found.`,
    );
  }
  if (
    chunks.length > 0 &&
    document.chunkCount !== undefined &&
    document.chunkCount !== chunks.length
  ) {
    problems.push(
      `${label} reports ${document.chunkCount} chunks, but ${chunks.length} were found.`,
    );
  }
  const chunkById = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const seenEmbeddings = new Set<string>();
  for (const embedding of embeddings) {
    if (embedding.documentId !== document.id) {
      problems.push(`A saved embedding of ${label} belongs to another document.`);
    }
    const chunk = chunkById.get(embedding.chunkId);
    if (!chunk) {
      problems.push(`A saved embedding of ${label} does not match a saved chunk.`);
      continue;
    }
    if (embedding.chunkIndex !== chunk.index) {
      problems.push(`A saved embedding of ${label} has the wrong chunk position.`);
    }
    if (embedding.dimensions !== embedding.vector.length) {
      problems.push(`A saved embedding of ${label} has the wrong vector size.`);
    }
    if (seenEmbeddings.has(embedding.chunkId)) {
      problems.push(`${label} has two saved embeddings for chunk ${embedding.chunkId}.`);
    }
    seenEmbeddings.add(embedding.chunkId);
    for (let index = 0; index < embedding.vector.length; index += 1) {
      if (!Number.isFinite(embedding.vector[index])) {
        problems.push(`A saved embedding of ${label} has an invalid value.`);
        break;
      }
    }
  }
  return problems;
}

function slug(value: string): string {
  const clean = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || 'backup';
}

export function backupFilename(
  scope: BackupScope,
  scopeName: string | null,
  now: Date = new Date(),
): string {
  const date = now.toISOString().slice(0, 10);
  if (scope === 'full') return `localrag-backup-${date}${BACKUP_EXTENSION}`;
  return `localrag-${scope}-${slug(scopeName ?? '')}-${date}${BACKUP_EXTENSION}`;
}

function checkCancel(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw new BackupCancelledError(message);
}

/**
 * Build a ZIP backup of all data, one workspace or one document. Every saved
 * record is checked first, so an incomplete or damaged record stops the export.
 */
export async function createBackupZip(
  options: BackupExportOptions,
): Promise<BackupExportResult> {
  const now = options.now ?? new Date();
  const scope = options.scope;
  let workspaces: Workspace[];
  let documents: DocumentFile[];
  let settings: Settings | null = null;
  let findings: SavedFinding[] = [];
  let searchHistory: SearchHistoryEntry[] = [];
  let scopeName: string | null = null;

  if (scope === 'full') {
    workspaces = [...options.workspaces];
    documents = [...options.documents];
    settings = options.settings ?? loadSettings();
    findings = loadFindings();
    searchHistory = loadSearchHistory();
    scopeName = 'All local data';
  } else if (scope === 'workspace') {
    const workspace = options.workspaces.find((item) => item.id === options.scopeId);
    if (!workspace) {
      fail('The workspace for this backup was not found. It may have been deleted.');
    }
    workspaces = [workspace];
    documents = options.documents.filter((item) => item.workspaceId === workspace.id);
    scopeName = workspace.name;
  } else {
    const document = options.documents.find((item) => item.id === options.scopeId);
    if (!document) {
      fail('The document for this backup was not found. It may have been deleted.');
    }
    const workspace = options.workspaces.find((item) => item.id === document.workspaceId);
    if (!workspace) {
      fail(
        'The workspace of this document was not found. Open Documents and add the document to a workspace again.',
      );
    }
    workspaces = [workspace];
    documents = [document];
    scopeName = document.name;
  }

  const total = documents.length + 1;
  const report = (done: number, stage: string) => {
    options.onProgress?.({
      stage,
      done,
      total,
      percent: Math.round((done / total) * 100),
    });
  };
  report(0, 'Preparing backup');

  const entries: ZipInputEntry[] = [];
  const documentFolders: Record<string, string> = {};
  const notes: string[] = [];
  let textsCount = 0;
  let chunkTotal = 0;
  let embeddingTotal = 0;

  for (let index = 0; index < documents.length; index += 1) {
    checkCancel(options.signal, 'The export was cancelled. No file was saved.');
    const document = documents[index];
    report(index, `Reading ${document.name}`);
    const { text, chunks } = await getDocumentContent(document.id);
    const embeddings = await getChunkEmbeddings(document.id);
    const savedText = text ?? null;
    const savedChunks = [...chunks].sort((a, b) => a.index - b.index);
    const savedEmbeddings = [...embeddings].sort((a, b) => a.chunkIndex - b.chunkIndex);
    const problems = documentContentProblems(
      document,
      savedText,
      savedChunks,
      savedEmbeddings,
    );
    if (problems.length > 0) {
      fail(`Cannot export “${document.name}”: ${problems[0]}`);
    }
    checkCancel(options.signal, 'The export was cancelled. No file was saved.');

    const folder = `documents/${index + 1}`;
    documentFolders[document.id] = folder;
    if (savedText === null && savedChunks.length === 0) {
      notes.push(
        `Document “${document.name}” has no saved text or chunks. Only its details were included.`,
      );
    }
    if (savedText) {
      entries.push({ path: `${folder}/text.json`, data: encodeJson(savedText) });
      textsCount += 1;
    }
    entries.push({ path: `${folder}/chunks.json`, data: encodeJson(savedChunks) });
    entries.push({
      path: `${folder}/embeddings.json`,
      data: encodeJson(encodeEmbeddings(savedEmbeddings)),
    });
    chunkTotal += savedChunks.length;
    embeddingTotal += savedEmbeddings.length;
    report(index + 1, `Packed ${document.name}`);
  }

  checkCancel(options.signal, 'The export was cancelled. No file was saved.');
  entries.push({ path: WORKSPACES_PATH, data: encodeJson(workspaces) });
  entries.push({ path: DOCUMENTS_PATH, data: encodeJson(documents) });
  if (scope === 'full') {
    entries.push({
      path: SETTINGS_PATH,
      data: encodeJson(settings ?? { defaultWorkspaceId: null }),
    });
    entries.push({ path: FINDINGS_PATH, data: encodeJson(findings) });
    entries.push({ path: SEARCH_HISTORY_PATH, data: encodeJson(searchHistory) });
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: 'LocalRAG',
    exportedAt: now.toISOString(),
    scope,
    scopeId: options.scopeId ?? null,
    scopeName,
    counts: {
      workspaces: workspaces.length,
      documents: documents.length,
      texts: textsCount,
      chunks: chunkTotal,
      embeddings: embeddingTotal,
      findings: findings.length,
      searchHistory: searchHistory.length,
    },
    documentFolders,
    notes,
  };
  entries.unshift({ path: MANIFEST_PATH, data: encodeJson(manifest) });

  let bytes: Uint8Array;
  try {
    bytes = createZip(entries);
  } catch (error) {
    fail(error instanceof ZipError ? error.message : 'The backup file could not be created.');
  }
  report(total, 'Backup ready');
  return { filename: backupFilename(scope, scopeName, now), bytes, manifest };
}

/* ------------------------------------------------------------------ */
/* Validation and import                                               */
/* ------------------------------------------------------------------ */

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`The backup is damaged: ${label} is not a valid record.`);
  return value;
}

function requireText(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`The backup is damaged: ${label} has an invalid ${key}.`);
  }
  return value.trim();
}

function optionalText(record: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    fail(`The backup is damaged: ${label} has an invalid ${key}.`);
  }
  return value;
}

function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  label: string,
  minimum = 0,
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < minimum
  ) {
    fail(`The backup is damaged: ${label} has an invalid ${key}.`);
  }
  return value;
}

function requireInteger(
  record: Record<string, unknown>,
  key: string,
  label: string,
  minimum = 0,
): number {
  const value = optionalInteger(record, key, label, minimum);
  if (value === undefined) {
    fail(`The backup is damaged: ${label} is missing ${key}.`);
  }
  return value;
}

function parseWorkspace(value: unknown): Workspace {
  const record = requireRecord(value, 'a workspace');
  const id = requireText(record, 'id', 'a workspace');
  const label = `workspace “${id}”`;
  const name = requireText(record, 'name', label);
  const createdAt = requireText(record, 'createdAt', label);
  if (typeof record.description !== 'string') {
    fail(`The backup is damaged: ${label} has an invalid description.`);
  }
  const workspace: Workspace = { id, name, description: record.description, createdAt };
  const updatedAt = optionalText(record, 'updatedAt', label);
  if (updatedAt !== undefined) workspace.updatedAt = updatedAt;
  return workspace;
}

function parseDocument(value: unknown): DocumentFile {
  const record = requireRecord(value, 'a document');
  const id = requireText(record, 'id', 'a document');
  const label = `document “${id}”`;
  const name = requireText(record, 'name', label);
  if (record.kind !== 'pdf' && record.kind !== 'txt' && record.kind !== 'md') {
    fail(`The backup is damaged: ${label} has an invalid kind.`);
  }
  const workspaceId = requireText(record, 'workspaceId', label);
  const addedAt = requireText(record, 'addedAt', label);
  const size = requireInteger(record, 'size', label);
  const document: DocumentFile = {
    id,
    name,
    kind: record.kind,
    size,
    workspaceId,
    addedAt,
  };
  if (record.status !== undefined) {
    if (record.status !== 'ready' && record.status !== 'error') {
      fail(`The backup is damaged: ${label} has an invalid status.`);
    }
    document.status = record.status;
  }
  const error = optionalText(record, 'error', label);
  if (error !== undefined) document.error = error;
  const pageCount = optionalInteger(record, 'pageCount', label);
  if (pageCount !== undefined) document.pageCount = pageCount;
  const chunkCount = optionalInteger(record, 'chunkCount', label);
  if (chunkCount !== undefined) document.chunkCount = chunkCount;
  const charCount = optionalInteger(record, 'charCount', label);
  if (charCount !== undefined) document.charCount = charCount;
  if (record.embeddingStatus !== undefined) {
    if (record.embeddingStatus !== 'ready' && record.embeddingStatus !== 'error') {
      fail(`The backup is damaged: ${label} has an invalid embedding status.`);
    }
    document.embeddingStatus = record.embeddingStatus;
  }
  const embeddingError = optionalText(record, 'embeddingError', label);
  if (embeddingError !== undefined) document.embeddingError = embeddingError;
  const embeddingModel = optionalText(record, 'embeddingModel', label);
  if (embeddingModel !== undefined) document.embeddingModel = embeddingModel;
  const embeddingDimensions = optionalInteger(record, 'embeddingDimensions', label, 1);
  if (embeddingDimensions !== undefined) document.embeddingDimensions = embeddingDimensions;
  const embeddedChunkCount = optionalInteger(record, 'embeddedChunkCount', label);
  if (embeddedChunkCount !== undefined) document.embeddedChunkCount = embeddedChunkCount;
  if (record.embeddingBackend !== undefined) {
    if (record.embeddingBackend !== 'webgpu' && record.embeddingBackend !== 'wasm') {
      fail(`The backup is damaged: ${label} has an invalid embedding backend.`);
    }
    document.embeddingBackend = record.embeddingBackend;
  }
  return document;
}

function parseDocumentText(value: unknown, documentId: string): DocumentText {
  const record = requireRecord(value, `the saved text of document “${documentId}”`);
  const label = `the saved text of document “${documentId}”`;
  const textDocumentId = requireText(record, 'documentId', label);
  const documentName = requireText(record, 'documentName', label);
  if (typeof record.text !== 'string') {
    fail(`The backup is damaged: ${label} has invalid text.`);
  }
  if (!Array.isArray(record.pages) || record.pages.some((page) => typeof page !== 'string')) {
    fail(`The backup is damaged: ${label} has invalid pages.`);
  }
  const extractedAt = requireText(record, 'extractedAt', label);
  return {
    documentId: textDocumentId,
    documentName,
    text: record.text,
    pages: record.pages as string[],
    extractedAt,
  };
}

function parseChunk(value: unknown, documentId: string): TextChunk {
  const record = requireRecord(value, `a saved chunk of document “${documentId}”`);
  const id = requireText(record, 'id', `a chunk of document “${documentId}”`);
  const label = `chunk “${id}”`;
  const chunkDocumentId = requireText(record, 'documentId', label);
  const documentName = requireText(record, 'documentName', label);
  const page = requireInteger(record, 'page', label, 1);
  const index = requireInteger(record, 'index', label);
  const start = requireInteger(record, 'start', label);
  const end = requireInteger(record, 'end', label);
  if (end < start) fail(`The backup is damaged: ${label} has an invalid range.`);
  if (typeof record.text !== 'string') {
    fail(`The backup is damaged: ${label} has invalid text.`);
  }
  return {
    id,
    documentId: chunkDocumentId,
    documentName,
    page,
    index,
    start,
    end,
    text: record.text,
  };
}

function parseEmbeddings(value: unknown, documentId: string): ChunkEmbedding[] {
  const label = `the embeddings of document “${documentId}”`;
  const record = requireRecord(value, label);
  if (!Array.isArray(record.entries)) {
    fail(`The backup is damaged: ${label} has an invalid entry list.`);
  }
  if (typeof record.vectors !== 'string') {
    fail(`The backup is damaged: ${label} has no vector data.`);
  }
  let vectorBytes: Uint8Array;
  try {
    vectorBytes = base64ToBytes(record.vectors);
  } catch {
    fail(`The backup is damaged: ${label} has unreadable vector data.`);
  }
  const view = new DataView(vectorBytes.buffer, vectorBytes.byteOffset, vectorBytes.byteLength);
  let offset = 0;
  const embeddings: ChunkEmbedding[] = [];
  for (let index = 0; index < record.entries.length; index += 1) {
    const entryRecord = requireRecord(record.entries[index], `embedding ${index + 1} in ${label}`);
    const entryLabel = `embedding ${index + 1} in ${label}`;
    const chunkId = requireText(entryRecord, 'chunkId', entryLabel);
    const entryDocumentId = requireText(entryRecord, 'documentId', entryLabel);
    const chunkIndex = requireInteger(entryRecord, 'chunkIndex', entryLabel);
    const model = requireText(entryRecord, 'model', entryLabel);
    const dimensions = requireInteger(entryRecord, 'dimensions', entryLabel, 1);
    const createdAt = requireText(entryRecord, 'createdAt', entryLabel);
    if (dimensions > 100_000 || offset + dimensions * 4 > vectorBytes.length) {
      fail(`The backup is damaged: ${entryLabel} has the wrong vector size.`);
    }
    const vector = new Float32Array(dimensions);
    for (let position = 0; position < dimensions; position += 1) {
      vector[position] = view.getFloat32(offset + position * 4, true);
    }
    offset += dimensions * 4;
    embeddings.push({
      chunkId,
      documentId: entryDocumentId,
      chunkIndex,
      model,
      dimensions,
      vector,
      createdAt,
    });
  }
  if (offset !== vectorBytes.length) {
    fail(`The backup is damaged: ${label} has extra vector data.`);
  }
  return embeddings;
}

function parseManifest(value: unknown): BackupManifest {
  const record = requireRecord(value, 'the backup manifest');
  if (record.format !== BACKUP_FORMAT || record.app !== 'LocalRAG') {
    fail('This ZIP file is not a LocalRAG backup.');
  }
  if (typeof record.version !== 'number' || !Number.isInteger(record.version)) {
    fail('The backup has no valid version.');
  }
  if (record.version > BACKUP_VERSION) {
    fail('This backup was made by a newer version of LocalRAG. Update the app and try again.');
  }
  if (record.version !== BACKUP_VERSION) {
    fail(`Backup version ${record.version} is not supported.`);
  }
  if (record.scope !== 'full' && record.scope !== 'workspace' && record.scope !== 'document') {
    fail('The backup has an unknown scope.');
  }
  const exportedAt = requireText(record, 'exportedAt', 'the backup manifest');
  const countsRecord = requireRecord(record.counts, 'the backup counts');
  const counts: BackupManifestCounts = {
    workspaces: requireInteger(countsRecord, 'workspaces', 'the backup counts'),
    documents: requireInteger(countsRecord, 'documents', 'the backup counts'),
    texts: requireInteger(countsRecord, 'texts', 'the backup counts'),
    chunks: requireInteger(countsRecord, 'chunks', 'the backup counts'),
    embeddings: requireInteger(countsRecord, 'embeddings', 'the backup counts'),
    findings: requireInteger(countsRecord, 'findings', 'the backup counts'),
    searchHistory: requireInteger(countsRecord, 'searchHistory', 'the backup counts'),
  };
  const foldersRecord = requireRecord(record.documentFolders, 'the backup file list');
  const documentFolders: Record<string, string> = {};
  for (const [documentId, folder] of Object.entries(foldersRecord)) {
    if (typeof folder !== 'string' || !/^documents\/[A-Za-z0-9_-]+$/.test(folder)) {
      fail(`The backup is damaged: the folder for document “${documentId}” is not valid.`);
    }
    documentFolders[documentId] = folder;
  }
  let notes: string[] = [];
  if (record.notes !== undefined) {
    if (!Array.isArray(record.notes) || record.notes.some((note) => typeof note !== 'string')) {
      fail('The backup is damaged: its notes are not valid.');
    }
    notes = record.notes as string[];
  }
  const scopeId = record.scopeId === null || record.scopeId === undefined ? null : requireText(record, 'scopeId', 'the backup manifest');
  const scopeName = record.scopeName === null || record.scopeName === undefined ? null : requireText(record, 'scopeName', 'the backup manifest');
  return {
    format: BACKUP_FORMAT,
    version: record.version,
    app: 'LocalRAG',
    exportedAt,
    scope: record.scope,
    scopeId,
    scopeName,
    counts,
    documentFolders,
    notes,
  };
}

function parseSettings(value: unknown): Settings {
  const record = requireRecord(value, 'the saved settings');
  const raw = record.defaultWorkspaceId;
  if (raw === null) return { defaultWorkspaceId: null };
  if (typeof raw !== 'string' || raw.trim() === '') {
    fail('The backup is damaged: the saved settings are not valid.');
  }
  return { defaultWorkspaceId: raw.trim() };
}

function decodeText(files: Map<string, Uint8Array>, path: string): string {
  const data = files.get(path);
  if (!data) fail(`The backup is incomplete: ${path} is missing.`);
  return decoder.decode(data);
}

function decodeJson(files: Map<string, Uint8Array>, path: string): unknown {
  const text = decodeText(files, path);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    fail(`The backup is damaged: ${path} is not valid JSON.`);
  }
}

/**
 * Read and verify a backup ZIP. Any missing, damaged or inconsistent record
 * stops the import with a clear error. Nothing is written to storage here.
 */
export function parseBackupZip(bytes: Uint8Array): BackupBundle {
  let entries: ZipEntry[];
  try {
    entries = readZip(bytes);
  } catch (error) {
    fail(
      error instanceof ZipError
        ? error.message
        : 'This file is not a valid ZIP archive.',
    );
  }
  const files = new Map(entries.map((entry) => [entry.path, entry.data]));
  const manifestData = files.get(MANIFEST_PATH);
  if (!manifestData) {
    fail('This ZIP file is not a LocalRAG backup. The manifest file is missing.');
  }
  const manifest = parseManifest(decodeJson(files, MANIFEST_PATH));

  const rawWorkspaces = decodeJson(files, WORKSPACES_PATH);
  if (!Array.isArray(rawWorkspaces)) {
    fail('The backup is damaged: the workspace list is not valid.');
  }
  const workspaces = rawWorkspaces.map(parseWorkspace);
  const workspaceIds = new Set<string>();
  for (const workspace of workspaces) {
    if (workspaceIds.has(workspace.id)) {
      fail(`The backup has two workspaces with the id ${workspace.id}.`);
    }
    workspaceIds.add(workspace.id);
  }

  const rawDocuments = decodeJson(files, DOCUMENTS_PATH);
  if (!Array.isArray(rawDocuments)) {
    fail('The backup is damaged: the document list is not valid.');
  }
  const documents: BackupDocumentRecord[] = [];
  const documentIds = new Set<string>();
  let textCount = 0;
  let chunkCount = 0;
  let embeddingCount = 0;

  for (const rawDocument of rawDocuments) {
    const document = parseDocument(rawDocument);
    if (documentIds.has(document.id)) {
      fail(`The backup has two documents with the id ${document.id}.`);
    }
    documentIds.add(document.id);
    if (!workspaceIds.has(document.workspaceId)) {
      fail(
        `The backup is incomplete: document “${document.name}” belongs to a workspace that is not in the backup.`,
      );
    }
    const folder = manifest.documentFolders[document.id];
    if (!folder) {
      fail(`The backup is incomplete: the content folder for “${document.name}” is missing.`);
    }
    const textPath = `${folder}/text.json`;
    let text: DocumentText | null = null;
    if (files.has(textPath)) {
      text = parseDocumentText(decodeJson(files, textPath), document.id);
    }
    const rawChunks = decodeJson(files, `${folder}/chunks.json`);
    if (!Array.isArray(rawChunks)) {
      fail(`The backup is damaged: the chunks of “${document.name}” are not valid.`);
    }
    const chunks = rawChunks.map((chunk) => parseChunk(chunk, document.id));
    const embeddings = parseEmbeddings(
      decodeJson(files, `${folder}/embeddings.json`),
      document.id,
    );
    const problems = documentContentProblems(document, text, chunks, embeddings);
    if (problems.length > 0) {
      const extra = problems.length > 1 ? ` (and ${problems.length - 1} more problems)` : '';
      fail(`The backup is damaged: ${problems[0]}${extra}`);
    }
    if (text) textCount += 1;
    chunkCount += chunks.length;
    embeddingCount += embeddings.length;
    documents.push({ document, text, chunks, embeddings });
  }

  if (
    manifest.counts.workspaces !== workspaces.length ||
    manifest.counts.documents !== documents.length ||
    manifest.counts.texts !== textCount ||
    manifest.counts.chunks !== chunkCount ||
    manifest.counts.embeddings !== embeddingCount
  ) {
    fail('The backup is incomplete: its file list does not match the saved records.');
  }

  let settings: Settings | null = null;
  let findings: SavedFinding[] = [];
  let searchHistory: SearchHistoryEntry[] = [];

  if (manifest.scope === 'full') {
    settings = parseSettings(decodeJson(files, SETTINGS_PATH));
    const rawFindings = decodeJson(files, FINDINGS_PATH);
    if (!Array.isArray(rawFindings)) {
      fail('The backup is damaged: the saved findings are not valid.');
    }
    findings = sanitizeFindings(rawFindings);
    if (findings.length !== rawFindings.length) {
      fail('The backup is damaged: it has invalid saved findings.');
    }
    const rawHistory = decodeJson(files, SEARCH_HISTORY_PATH);
    if (!Array.isArray(rawHistory)) {
      fail('The backup is damaged: the search history is not valid.');
    }
    searchHistory = sanitizeSearchHistory(rawHistory);
    if (searchHistory.length !== rawHistory.length) {
      fail('The backup is damaged: it has invalid search history entries.');
    }
    if (
      manifest.counts.findings !== findings.length ||
      manifest.counts.searchHistory !== searchHistory.length
    ) {
      fail('The backup is incomplete: its file list does not match the saved records.');
    }
  }

  return { manifest, workspaces, documents, settings, findings, searchHistory };
}

/** Ids in the backup that already exist in this browser. */
export function findImportConflicts(
  bundle: BackupBundle,
  existingWorkspaces: Workspace[],
  existingDocuments: DocumentFile[],
): ImportConflictSummary {
  const workspaceIds = new Set(existingWorkspaces.map((workspace) => workspace.id));
  const documentIds = new Set(existingDocuments.map((document) => document.id));
  return {
    workspaceIds: bundle.workspaces
      .filter((workspace) => workspaceIds.has(workspace.id))
      .map((workspace) => workspace.id),
    documentIds: bundle.documents
      .filter((record) => documentIds.has(record.document.id))
      .map((record) => record.document.id),
  };
}

function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function generateUniqueId(used: Set<string>): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = createId();
    if (!used.has(id)) return id;
  }
  return fail('A new id could not be created for a copy. Try again.');
}

/**
 * Decide what the restore will do with every record. Conflicts are handled by
 * the chosen strategy: keep the current record, restore a copy with new ids,
 * or replace the current record.
 */
export function planRestore(
  bundle: BackupBundle,
  strategy: ConflictStrategy,
  existing: { workspaces: Workspace[]; documents: DocumentFile[] },
): RestorePlan {
  const existingWorkspaceIds = new Set(existing.workspaces.map((workspace) => workspace.id));
  const existingDocumentIds = new Set(existing.documents.map((document) => document.id));
  const usedWorkspaceIds = new Set<string>([
    ...existingWorkspaceIds,
    ...bundle.workspaces.map((workspace) => workspace.id),
  ]);
  const usedDocumentIds = new Set<string>([
    ...existingDocumentIds,
    ...bundle.documents.map((record) => record.document.id),
  ]);
  const warnings: string[] = [];

  const workspacePlan: PlannedWorkspace[] = [];
  const workspaceIdMap = new Map<string, string>();
  const finalWorkspaceIds = new Set(existingWorkspaceIds);

  for (const workspace of bundle.workspaces) {
    const conflict = existingWorkspaceIds.has(workspace.id);
    if (!conflict) {
      workspacePlan.push({ workspace, originalId: workspace.id, action: 'add' });
      workspaceIdMap.set(workspace.id, workspace.id);
      finalWorkspaceIds.add(workspace.id);
      continue;
    }
    if (strategy === 'skip') {
      workspacePlan.push({ workspace, originalId: workspace.id, action: 'skip' });
      workspaceIdMap.set(workspace.id, workspace.id);
      continue;
    }
    if (strategy === 'replace') {
      workspacePlan.push({ workspace, originalId: workspace.id, action: 'replace' });
      workspaceIdMap.set(workspace.id, workspace.id);
      finalWorkspaceIds.add(workspace.id);
      continue;
    }
    const newId = generateUniqueId(usedWorkspaceIds);
    usedWorkspaceIds.add(newId);
    workspaceIdMap.set(workspace.id, newId);
    finalWorkspaceIds.add(newId);
    workspacePlan.push({
      workspace: { ...workspace, id: newId },
      originalId: workspace.id,
      action: 'add',
    });
  }

  const documentPlan: PlannedDocument[] = [];
  const documentIdMap = new Map<string, string>();
  const chunkIdMap = new Map<string, string>();

  for (const record of bundle.documents) {
    const original = record.document;
    const conflict = existingDocumentIds.has(original.id);
    let action: RestoreAction;
    if (!conflict) action = 'add';
    else if (strategy === 'copy') action = 'add';
    else if (strategy === 'replace') action = 'replace';
    else action = 'skip';

    if (action === 'skip') {
      documentIdMap.set(original.id, original.id);
      documentPlan.push({
        document: original,
        text: record.text,
        chunks: record.chunks,
        embeddings: record.embeddings,
        originalId: original.id,
        action,
      });
      continue;
    }

    let documentId = original.id;
    if (conflict && strategy === 'copy') {
      documentId = generateUniqueId(usedDocumentIds);
      usedDocumentIds.add(documentId);
    }
    const workspaceId = workspaceIdMap.get(original.workspaceId) ?? original.workspaceId;
    if (!finalWorkspaceIds.has(workspaceId)) {
      fail(
        `The backup has a document “${original.name}” for a workspace that is in neither the backup nor this browser.`,
      );
    }
    documentIdMap.set(original.id, documentId);
    const document: DocumentFile = { ...original, id: documentId, workspaceId };
    const renamed = documentId !== original.id;
    const chunks: TextChunk[] = record.chunks.map((chunk) => {
      const chunkId = renamed ? `${documentId}:${chunk.index}` : chunk.id;
      chunkIdMap.set(chunk.id, chunkId);
      return renamed
        ? { ...chunk, id: chunkId, documentId, documentName: document.name }
        : { ...chunk };
    });
    const text: DocumentText | null = record.text
      ? renamed
        ? { ...record.text, documentId, documentName: document.name }
        : { ...record.text }
      : null;
    const embeddings: ChunkEmbedding[] = record.embeddings.map((embedding) => ({
      ...embedding,
      chunkId: chunkIdMap.get(embedding.chunkId) ?? embedding.chunkId,
      documentId,
      vector: new Float32Array(embedding.vector),
    }));
    documentPlan.push({
      document,
      text,
      chunks,
      embeddings,
      originalId: original.id,
      action,
    });
  }

  const remapFindings = (findings: SavedFinding[]): SavedFinding[] =>
    findings.map((finding) => ({
      ...finding,
      citations: finding.citations.map((citation) => ({
        ...citation,
        documentId: documentIdMap.get(citation.documentId) ?? citation.documentId,
        chunkId: chunkIdMap.get(citation.chunkId) ?? citation.chunkId,
      })),
    }));

  const remapHistory = (entries: SearchHistoryEntry[]): SearchHistoryEntry[] =>
    entries.map((entry) => {
      const documentIds = entry.documentIds?.map(
        (id) => documentIdMap.get(id) ?? id,
      );
      return {
        ...entry,
        documentId:
          entry.documentId === 'all'
            ? 'all'
            : (documentIdMap.get(entry.documentId) ?? entry.documentId),
        ...(documentIds ? { documentIds } : {}),
      };
    });

  const plannedSettings: Settings | null = bundle.settings
    ? {
        defaultWorkspaceId: bundle.settings.defaultWorkspaceId
          ? (workspaceIdMap.get(bundle.settings.defaultWorkspaceId) ??
            bundle.settings.defaultWorkspaceId)
          : null,
      }
    : null;

  return {
    workspaces: workspacePlan,
    documents: documentPlan,
    settings: plannedSettings,
    findings: remapFindings(bundle.findings),
    searchHistory: remapHistory(bundle.searchHistory),
    warnings,
  };
}

/**
 * Restore a verified backup. Saved content is written in one IndexedDB
 * transaction. If it fails, the document list is rolled back and no data
 * from the backup stays in this browser.
 */
export async function applyBackup(
  bundle: BackupBundle,
  strategy: ConflictStrategy,
  options: RestoreOptions = {},
): Promise<RestoreOutcome> {
  const signal = options.signal;
  const report = (percent: number, stage: string) =>
    options.onProgress?.({ stage, done: percent, total: 100, percent });
  const cancelMessage = 'The import was cancelled. No data was changed.';

  checkCancel(signal, cancelMessage);
  report(5, 'Checking saved data');
  const existingWorkspaces = loadWorkspaces();
  const existingDocuments = loadDocuments();
  const existingSettings = loadSettings();
  if (existingDocuments.length === 0 && bundle.documents.length > 0) {
    // Small pause so the progress state can be shown before heavy work starts.
    await Promise.resolve();
  }
  const plan = planRestore(bundle, strategy, {
    workspaces: existingWorkspaces,
    documents: existingDocuments,
  });
  checkCancel(signal, cancelMessage);

  const replacedWorkspaces = new Map<string, Workspace>();
  const addedWorkspaces: Workspace[] = [];
  for (const item of plan.workspaces) {
    if (item.action === 'replace') replacedWorkspaces.set(item.originalId, item.workspace);
    if (item.action === 'add') addedWorkspaces.push(item.workspace);
  }
  const nextWorkspaces = [
    ...addedWorkspaces,
    ...existingWorkspaces.map((workspace) => replacedWorkspaces.get(workspace.id) ?? workspace),
  ];

  const replacedDocuments = new Map<string, DocumentFile>();
  const addedDocuments: DocumentFile[] = [];
  for (const item of plan.documents) {
    if (item.action === 'replace') replacedDocuments.set(item.originalId, item.document);
    if (item.action === 'add') addedDocuments.push(item.document);
  }
  const nextDocuments = [
    ...addedDocuments,
    ...existingDocuments.map((document) => replacedDocuments.get(document.id) ?? document),
  ];

  const workspaceIds = new Set(nextWorkspaces.map((workspace) => workspace.id));
  let nextDefault = existingSettings.defaultWorkspaceId;
  const existingDefaultValid = nextDefault !== null && workspaceIds.has(nextDefault);
  if (bundle.manifest.scope === 'full' && !existingDefaultValid) {
    const backupDefault = plan.settings?.defaultWorkspaceId ?? null;
    nextDefault = backupDefault !== null && workspaceIds.has(backupDefault) ? backupDefault : null;
  } else if (!existingDefaultValid) {
    nextDefault = null;
  }
  const nextSettings: Settings = { defaultWorkspaceId: nextDefault };
  const settingsChanged =
    nextSettings.defaultWorkspaceId !== existingSettings.defaultWorkspaceId;

  const contentRecords: RestoredDocumentContent[] = [];
  for (const item of plan.documents) {
    if (item.action === 'skip') continue;
    contentRecords.push({
      documentId: item.document.id,
      text: item.text,
      chunks: item.chunks,
      embeddings: item.embeddings,
      replace: item.action === 'replace',
    });
  }

  const existingFindings = bundle.manifest.scope === 'full' ? loadFindings() : [];
  const existingHistory = bundle.manifest.scope === 'full' ? loadSearchHistory() : [];
  const knownFindingIds = new Set(existingFindings.map((finding) => finding.id));
  const addedFindings =
    bundle.manifest.scope === 'full'
      ? plan.findings.filter((finding) => !knownFindingIds.has(finding.id))
      : [];
  const nextFindings = [...addedFindings, ...existingFindings];
  const knownHistoryIds = new Set(existingHistory.map((entry) => entry.id));
  const addedHistory =
    bundle.manifest.scope === 'full'
      ? plan.searchHistory.filter((entry) => !knownHistoryIds.has(entry.id))
      : [];
  const nextHistory = [...addedHistory, ...existingHistory];
  const warnings: string[] = [];
  if (nextFindings.length > MAX_FINDINGS) {
    warnings.push(
      `Only the newest ${MAX_FINDINGS} saved findings were kept. ${nextFindings.length - MAX_FINDINGS} older findings were not restored.`,
    );
  }
  if (nextHistory.length > MAX_SEARCH_HISTORY) {
    warnings.push(
      `Only the newest ${MAX_SEARCH_HISTORY} saved searches were kept. ${nextHistory.length - MAX_SEARCH_HISTORY} older searches were not restored.`,
    );
  }

  const rollbackMetadata = () => {
    saveWorkspaces(existingWorkspaces);
    saveDocuments(existingDocuments);
    saveSettings(existingSettings);
  };

  checkCancel(signal, cancelMessage);
  report(45, 'Saving restored data');

  const metadataOk =
    saveWorkspaces(nextWorkspaces) &&
    saveDocuments(nextDocuments) &&
    (!settingsChanged || saveSettings(nextSettings));
  if (!metadataOk) {
    rollbackMetadata();
    fail(
      'The backup details could not be saved in this browser. Browser storage may be full. No data was changed.',
    );
  }

  checkCancel(signal, cancelMessage);
  report(65, 'Restoring saved text, chunks and embeddings');
  try {
    await restoreDocumentContents(contentRecords);
  } catch (error) {
    rollbackMetadata();
    fail(
      describeStorageError(
        error,
        'The restored documents could not be saved in this browser. No data was changed.',
      ),
    );
  }

  if (bundle.manifest.scope === 'full') {
    if (!saveFindings(nextFindings.slice(0, MAX_FINDINGS))) {
      warnings.push('Saved findings from the backup could not be stored in this browser.');
    }
    saveSearchHistory(nextHistory.slice(0, MAX_SEARCH_HISTORY));
  }

  report(100, 'Restore complete');

  return {
    workspacesAdded: plan.workspaces.filter((item) => item.action === 'add').length,
    workspacesReplaced: plan.workspaces.filter((item) => item.action === 'replace').length,
    workspacesSkipped: plan.workspaces.filter((item) => item.action === 'skip').length,
    documentsAdded: plan.documents.filter((item) => item.action === 'add').length,
    documentsReplaced: plan.documents.filter((item) => item.action === 'replace').length,
    documentsSkipped: plan.documents.filter((item) => item.action === 'skip').length,
    textsRestored: contentRecords.filter((record) => record.text !== null).length,
    chunksRestored: contentRecords.reduce((sum, record) => sum + record.chunks.length, 0),
    embeddingsRestored: contentRecords.reduce(
      (sum, record) => sum + record.embeddings.length,
      0,
    ),
    findingsAdded: addedFindings.length,
    searchesAdded: addedHistory.length,
    warnings,
  };
}
