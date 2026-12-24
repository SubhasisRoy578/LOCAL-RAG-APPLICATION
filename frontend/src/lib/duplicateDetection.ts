import type { DocumentFile, DocumentText } from '@/types';

export type DuplicateReason = 'same-file' | 'same-content' | 'same-file-and-content';

export interface DuplicateGroup {
  key: string;
  documentIds: string[];
  reason: DuplicateReason;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Normalize saved text so differences in spacing and case do not hide a match. */
export function normalizeDocumentText(text: string): string {
  return normalizeText(text).toLowerCase();
}

/** Small deterministic hash for saved document text. Empty text returns ''. */
export function hashText(text: string): string {
  const normalized = normalizeDocumentText(text);
  if (!normalized) return '';
  let hash = 0x811c9dc5;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `${normalized.length.toString(16)}-${hex}`;
}

export function hashDocumentText(text: Pick<DocumentText, 'text' | 'pages'>): string {
  const source = text.pages.length > 0 ? text.pages.join('\n') : text.text;
  return hashText(source);
}

export function metadataDuplicateKey(
  document: Pick<DocumentFile, 'name' | 'size' | 'kind'>,
): string {
  return `${document.kind}:${document.size}:${normalizeText(document.name).toLowerCase()}`;
}

export function duplicateReasonLabel(reason: DuplicateReason): string {
  switch (reason) {
    case 'same-file':
      return 'Same name, type and size';
    case 'same-content':
      return 'Same saved text';
    case 'same-file-and-content':
      return 'Same name, type, size and saved text';
  }
}

/**
 * Group documents that look like duplicates. Two documents are linked when
 * they have the same name, type and size, or the same saved text hash.
 * Detected groups are only suggestions; nothing is deleted automatically.
 */
export function findDuplicateGroups(
  documents: DocumentFile[],
  contentHashes?: Map<string, string>,
): DuplicateGroup[] {
  const parent = new Map<string, string>();
  const order = new Map<string, number>();
  documents.forEach((document, index) => {
    parent.set(document.id, document.id);
    order.set(document.id, index);
  });

  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    let current = id;
    while (parent.get(current) !== root) {
      const next = parent.get(current) ?? root;
      parent.set(current, root);
      current = next;
    }
    return root;
  };

  const union = (a: string, b: string) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    if ((order.get(rootA) ?? 0) <= (order.get(rootB) ?? 0)) {
      parent.set(rootB, rootA);
    } else {
      parent.set(rootA, rootB);
    }
  };

  const metadataBuckets = new Map<string, string[]>();
  const contentBuckets = new Map<string, string[]>();
  for (const document of documents) {
    const metaKey = metadataDuplicateKey(document);
    const metaList = metadataBuckets.get(metaKey);
    if (metaList) metaList.push(document.id);
    else metadataBuckets.set(metaKey, [document.id]);

    const contentHash = contentHashes?.get(document.id) ?? '';
    if (contentHash) {
      const contentList = contentBuckets.get(contentHash);
      if (contentList) contentList.push(document.id);
      else contentBuckets.set(contentHash, [document.id]);
    }
  }

  for (const ids of metadataBuckets.values()) {
    for (let index = 1; index < ids.length; index += 1) union(ids[0], ids[index]);
  }
  for (const ids of contentBuckets.values()) {
    for (let index = 1; index < ids.length; index += 1) union(ids[0], ids[index]);
  }

  const groups = new Map<string, string[]>();
  for (const document of documents) {
    const root = find(document.id);
    const list = groups.get(root);
    if (list) list.push(document.id);
    else groups.set(root, [document.id]);
  }

  const result: DuplicateGroup[] = [];
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const idSet = new Set(ids);
    let hasSameFile = false;
    let hasSameContent = false;
    for (const bucket of metadataBuckets.values()) {
      const inGroup = bucket.filter((id) => idSet.has(id));
      if (inGroup.length > 1) {
        hasSameFile = true;
        break;
      }
    }
    for (const bucket of contentBuckets.values()) {
      const inGroup = bucket.filter((id) => idSet.has(id));
      if (inGroup.length > 1) {
        hasSameContent = true;
        break;
      }
    }
    const reason: DuplicateReason =
      hasSameFile && hasSameContent
        ? 'same-file-and-content'
        : hasSameFile
          ? 'same-file'
          : 'same-content';
    result.push({ key: ids[0], documentIds: ids, reason });
  }
  result.sort(
    (a, b) =>
      (order.get(a.documentIds[0]) ?? 0) - (order.get(b.documentIds[0]) ?? 0),
  );
  return result;
}
