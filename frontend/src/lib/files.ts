import type { FileKind } from '@/types';

export const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB
export const MAX_FILE_NAME_LENGTH = 180;

export const ACCEPTED_EXTENSIONS = '.pdf,.txt,.md,.markdown';

const KIND_BY_EXTENSION: Record<string, FileKind> = {
  pdf: 'pdf',
  txt: 'txt',
  md: 'md',
  markdown: 'md',
};

export const KIND_LABEL: Record<FileKind, string> = {
  pdf: 'PDF',
  txt: 'TXT',
  md: 'Markdown',
};

export function getFileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Remove control characters and path separators from a saved file name. */
export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001F\u007F/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'document';
  if (cleaned.length <= MAX_FILE_NAME_LENGTH) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : '';
  const base = extension ? cleaned.slice(0, dot) : cleaned;
  return `${base.slice(0, Math.max(1, MAX_FILE_NAME_LENGTH - extension.length))}${extension}`;
}

/** Returns the file kind, or null when the file type is not supported. */
export function getFileKind(file: Pick<File, 'name'>): FileKind | null {
  return KIND_BY_EXTENSION[getFileExtension(sanitizeFileName(file.name))] ?? null;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
