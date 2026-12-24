import type { InsightCitation } from '@/lib/insights';

/** Local storage key for saved findings. Data stays in this browser. */
export const FINDINGS_KEY = 'localrag.findings';

/** Maximum number of saved findings. */
export const MAX_FINDINGS = 100;

export type FindingKind = 'summary' | 'key-fact' | 'topic' | 'comparison';

export type FindingCitation = InsightCitation;

export interface SavedFinding {
  id: string;
  kind: FindingKind;
  title: string;
  text: string;
  citations: FindingCitation[];
  createdAt: string;
}

export interface NewFinding {
  kind: FindingKind;
  title: string;
  text: string;
  citations: FindingCitation[];
}

const FINDING_KINDS: FindingKind[] = ['summary', 'key-fact', 'topic', 'comparison'];

function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sanitizeCitation(value: unknown): FindingCitation | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const chunkId = asString(record.chunkId);
  const documentId = asString(record.documentId);
  const documentName = asString(record.documentName);
  const quote = asString(record.quote);
  const page = record.page;
  const chunkIndex = record.chunkIndex;
  if (
    !chunkId ||
    !documentId ||
    !documentName ||
    !quote ||
    typeof page !== 'number' ||
    !Number.isFinite(page) ||
    page < 1 ||
    typeof chunkIndex !== 'number' ||
    !Number.isFinite(chunkIndex) ||
    chunkIndex < 0
  ) {
    return null;
  }
  return {
    chunkId,
    documentId,
    documentName,
    quote: quote.slice(0, 2000),
    page: Math.floor(page),
    chunkIndex: Math.floor(chunkIndex),
  };
}

/** Accept only well-formed findings with at least one citation. */
export function sanitizeFindings(value: unknown): SavedFinding[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const findings: SavedFinding[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = asString(record.id);
    const kind = FINDING_KINDS.find((candidate) => candidate === record.kind);
    const title = asString(record.title);
    const text = asString(record.text);
    const createdAt = asString(record.createdAt);
    if (!id || !kind || !title || !text || !createdAt || seen.has(id)) continue;
    const citations = Array.isArray(record.citations)
      ? record.citations
          .map(sanitizeCitation)
          .filter((citation): citation is FindingCitation => citation !== null)
      : [];
    if (citations.length === 0) continue;
    seen.add(id);
    findings.push({
      id,
      kind,
      title: title.slice(0, 200),
      text: text.slice(0, 12000),
      citations: citations.slice(0, 12),
      createdAt,
    });
    if (findings.length >= MAX_FINDINGS) break;
  }
  return findings;
}

function backupRaw(raw: string): void {
  if (!raw.trim()) return;
  try {
    localStorage.setItem(`${FINDINGS_KEY}.backup`, raw);
  } catch {
    // Backup is best effort. The original value stays in place.
  }
}

/** Read saved findings from this browser. Damaged data is backed up first. */
export function loadFindings(): SavedFinding[] {
  try {
    const raw = localStorage.getItem(FINDINGS_KEY);
    if (raw === null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      backupRaw(raw);
      return [];
    }
    if (!Array.isArray(parsed)) {
      backupRaw(raw);
      return [];
    }
    return sanitizeFindings(parsed);
  } catch {
    return [];
  }
}

/** Write saved findings to this browser. Returns false when storage fails. */
export function saveFindings(entries: SavedFinding[]): boolean {
  try {
    localStorage.setItem(
      FINDINGS_KEY,
      JSON.stringify(sanitizeFindings(entries.slice(0, MAX_FINDINGS))),
    );
    return true;
  } catch {
    return false;
  }
}

function findingKey(entry: NewFinding): string {
  return [
    entry.kind,
    entry.title.trim().toLowerCase(),
    entry.text.trim().toLowerCase(),
    entry.citations.map((citation) => `${citation.chunkId}:${citation.quote}`).join('\u0000'),
  ].join('\u0001');
}

/**
 * Add a finding at the top of the list. An identical finding is not saved
 * twice. Every finding keeps its citations.
 */
export function addFinding(
  entries: SavedFinding[],
  input: NewFinding,
  now: Date = new Date(),
): { entries: SavedFinding[]; finding: SavedFinding; duplicate: boolean } {
  const clean: NewFinding = {
    kind: input.kind,
    title: input.title.trim(),
    text: input.text.trim(),
    citations: input.citations
      .map(sanitizeCitation)
      .filter((citation): citation is FindingCitation => citation !== null),
  };
  const key = findingKey(clean);
  const existing = entries.find((entry) => findingKey(entry) === key);
  if (existing) {
    return { entries, finding: existing, duplicate: true };
  }
  const finding: SavedFinding = {
    id: createId(),
    kind: clean.kind,
    title: clean.title.slice(0, 200) || 'Finding',
    text: clean.text.slice(0, 12000),
    citations: clean.citations.slice(0, 12),
    createdAt: now.toISOString(),
  };
  return {
    entries: [finding, ...entries].slice(0, MAX_FINDINGS),
    finding,
    duplicate: false,
  };
}

export function removeFinding(entries: SavedFinding[], id: string): SavedFinding[] {
  return entries.filter((entry) => entry.id !== id);
}

export const FINDING_KIND_LABEL: Record<FindingKind, string> = {
  summary: 'Summary',
  'key-fact': 'Key information',
  topic: 'Topic or keyword',
  comparison: 'Comparison',
};
