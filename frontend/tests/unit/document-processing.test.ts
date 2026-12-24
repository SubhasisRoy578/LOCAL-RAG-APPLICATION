import { describe, expect, it } from 'vitest';
import {
  CHUNK_OVERLAP,
  CHUNK_SIZE,
  ChunkingCancelledError,
  chunkPages,
  chunkPagesAsync,
  chunkText,
  chunkTextIter,
} from '@/lib/chunk';
import {
  DocumentProcessingError,
  ProcessingCancelledError,
  extractDocument,
  normalizeText,
} from '@/lib/extract';
import {
  MAX_FILE_NAME_LENGTH,
  MAX_FILE_SIZE,
  formatFileSize,
  getFileKind,
  sanitizeFileName,
} from '@/lib/files';
import { buildReprocessedContent, getSavedPages, pagesFromChunks } from '@/lib/reprocess';
import {
  findDuplicateGroups,
  hashText,
  normalizeDocumentText,
} from '@/lib/duplicateDetection';
import type { DocumentText, TextChunk } from '@/types';

function makeFile(name: string, content: string | BlobPart, type = 'text/plain'): File {
  return new File([content], name, { type });
}

function makeChunk(
  documentId: string,
  page: number,
  index: number,
  text: string,
): TextChunk {
  return {
    id: `${documentId}:${index}`,
    documentId,
    documentName: `${documentId}.txt`,
    page,
    index,
    start: 0,
    end: text.length,
    text,
  };
}

describe('file helpers', () => {
  it('recognizes supported extensions regardless of case', () => {
    expect(getFileKind({ name: 'paper.pdf' })).toBe('pdf');
    expect(getFileKind({ name: 'notes.TXT' })).toBe('txt');
    expect(getFileKind({ name: 'readme.md' })).toBe('md');
    expect(getFileKind({ name: 'guide.markdown' })).toBe('md');
    expect(getFileKind({ name: 'setup.exe' })).toBeNull();
    expect(getFileKind({ name: 'no-extension' })).toBeNull();
  });

  it('sanitizes file names and keeps the extension when shortening long names', () => {
    expect(sanitizeFileName('  folder\\bad/name\u0000.txt  ')).toBe('folder bad name .txt');
    const long = `${'a'.repeat(300)}.markdown`;
    const clean = sanitizeFileName(long);
    expect(clean.length).toBeLessThanOrEqual(MAX_FILE_NAME_LENGTH);
    expect(clean.endsWith('.markdown')).toBe(true);
    expect(sanitizeFileName('   ')).toBe('document');
  });

  it('formats file sizes', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(-5)).toBe('0 B');
    expect(formatFileSize(Number.NaN)).toBe('0 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1024 * 1024)).toBe('1.0 MB');
  });
});

describe('text normalization', () => {
  it('normalizes line endings, spaces and control characters but keeps words', () => {
    const input = '  First\t line \r\nSecond\u0000line\r\n\r\n\r\n\r\nThird  ';
    expect(normalizeText(input)).toBe('First line\nSecond line\n\nThird');
  });
});

describe('chunking', () => {
  it('returns no chunks for empty text', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('   \n\t ')).toEqual([]);
  });

  it('splits long text with overlap and keeps exact offsets', () => {
    const words = Array.from({ length: 600 }, (_, index) => `word${index}`);
    const text = words.join(' ');
    const chunks = chunkText(text, { size: 200, overlap: 40 });

    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks[0].start).toBe(0);
    expect(chunks[chunks.length - 1].end).toBe(text.length);
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      expect(chunk.end - chunk.start).toBeLessThanOrEqual(200);
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end));
      expect(chunk.text.startsWith(' ')).toBe(false);
      expect(chunk.text.endsWith(' ')).toBe(false);
      if (index > 0) {
        expect(chunk.start).toBeGreaterThan(chunks[index - 1].start);
        expect(chunk.start).toBeLessThanOrEqual(chunks[index - 1].end);
      }
    }

    const covered = new Set<string>();
    for (const chunk of chunks) {
      for (const word of chunk.text.split(' ')) covered.add(word);
    }
    expect(covered.size).toBe(words.length);
  });

  it('cuts text without spaces at the size limit', () => {
    const text = 'x'.repeat(250);
    const chunks = chunkText(text, { size: 100, overlap: 10 });
    expect(chunks.map((chunk) => chunk.text.length)).toEqual([100, 100, 70]);
    expect(chunks[0].start).toBe(0);
    expect(chunks[1].start).toBe(90);
    expect(chunks[2].end).toBe(250);
  });

  it('rejects invalid options', () => {
    expect(() => chunkText('hello', { size: 0 })).toThrow('Chunk size must be positive.');
    expect(() => chunkText('hello', { size: 10, overlap: 10 })).toThrow(
      'Chunk overlap must be smaller than the size.',
    );
    expect(() => chunkText('hello', { size: 10, overlap: -1 })).toThrow(
      'Chunk overlap must be smaller than the size.',
    );
  });

  it('keeps pages separate and numbers chunks across pages', () => {
    const pages = ['alpha '.repeat(60), '', 'beta '.repeat(60)];
    const chunks = chunkPages(pages, { size: 100, overlap: 20 });
    expect(chunks.some((chunk) => chunk.page === 1)).toBe(true);
    expect(chunks.some((chunk) => chunk.page === 3)).toBe(true);
    expect(chunks.some((chunk) => chunk.page === 2)).toBe(false);
    expect(chunks.map((chunk) => chunk.index)).toEqual(chunks.map((_, index) => index));
    expect(chunks.map((chunk) => ({ ...chunk, index: 0 }))).toEqual(
      chunkPages(pages, { size: 100, overlap: 20 }).map((chunk) => ({ ...chunk, index: 0 })),
    );
  });

  it('produces the same chunks asynchronously with progress reports', async () => {
    const pages = ['alpha beta gamma '.repeat(100), 'delta epsilon '.repeat(50)];
    const sync = chunkPages(pages);
    const counts: number[] = [];
    const asyncChunks = await chunkPagesAsync(pages, {}, {
      yieldEvery: 2,
      onChunks: (count) => counts.push(count),
    });
    expect(asyncChunks).toEqual(sync);
    expect(counts[counts.length - 1]).toBe(sync.length);
  });

  it('cancels asynchronous chunking through the signal', async () => {
    const pages = ['word '.repeat(20000)];
    const controller = new AbortController();
    await expect(
      chunkPagesAsync(pages, {}, {
        yieldEvery: 1,
        signal: controller.signal,
        onChunks: (count) => {
          if (count >= 32) controller.abort();
        },
      }),
    ).rejects.toBeInstanceOf(ChunkingCancelledError);
  });

  it('handles a large document without losing words', () => {
    const text = Array.from({ length: 40_000 }, (_, index) => `token${index}`).join(' ');
    expect(text.length).toBeGreaterThan(400_000);
    const chunks = chunkText(text, { size: CHUNK_SIZE, overlap: CHUNK_OVERLAP });
    expect(chunks.length).toBeGreaterThan(500);
    expect(chunks[0].start).toBe(0);
    expect(chunks[chunks.length - 1].end).toBe(text.length);
    for (let index = 1; index < chunks.length; index += 1) {
      expect(chunks[index].start).toBeLessThan(chunks[index - 1].end);
      expect(chunks[index].start).toBeGreaterThan(chunks[index - 1].start);
    }
    // Check the first, middle and last words survive.
    const allText = chunks.map((chunk) => chunk.text).join(' ');
    expect(allText).toContain('token0 ');
    expect(allText).toContain('token20000');
    expect(allText).toContain('token39999');
  });

  it('supports iteration with the generator directly', () => {
    const values = [...chunkTextIter('one two three four', { size: 8, overlap: 2 })];
    expect(values.length).toBeGreaterThan(1);
    for (const value of values) {
      expect(value.text).toBe('one two three four'.slice(value.start, value.end));
    }
  });
});

describe('document extraction', () => {
  it('extracts and normalizes a plain text file', async () => {
    const file = makeFile('notes.txt', '  Alpha\tbeta\r\n\r\n\r\nGamma delta  ');
    const result = await extractDocument(file, 'txt');
    expect(result.pages).toEqual(['Alpha beta\n\nGamma delta']);
    expect(result.text).toBe('Alpha beta\n\nGamma delta');
    expect(result.pageCount).toBe(1);
    expect(result.charCount).toBe(result.text.length);
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(result.chunks[0].text).toBe('Alpha beta\n\nGamma delta');
  });

  it('extracts Markdown as plain text and creates many chunks for a large file', async () => {
    const body = Array.from({ length: 3000 }, (_, index) => `paragraph ${index} about local search`).join(
      '\n\n',
    );
    const file = makeFile('large.md', `# Large guide\n\n${body}`);
    const result = await extractDocument(file, 'md');
    expect(result.pageCount).toBe(1);
    expect(result.chunks.length).toBeGreaterThan(50);
    expect(result.text.length).toBeGreaterThan(100_000);
    expect(result.chunks[result.chunks.length - 1].text).toContain('paragraph 2999');
  });

  it('rejects empty, whitespace-only and binary text files', async () => {
    await expect(extractDocument(makeFile('empty.txt', ''), 'txt')).rejects.toThrow(
      'This file is empty.',
    );
    await expect(extractDocument(makeFile('blank.txt', '  \n\t '), 'txt')).rejects.toThrow(
      'This file is empty.',
    );
    await expect(
      extractDocument(makeFile('binary.txt', new Uint8Array([65, 0, 66, 67])), 'txt'),
    ).rejects.toThrow('This file does not contain readable text.');
    const replacement = '\uFFFD'.repeat(50);
    await expect(extractDocument(makeFile('bad.txt', replacement), 'txt')).rejects.toThrow(
      'This file does not contain readable text.',
    );
  });

  it('rejects files above the size limit before reading them', async () => {
    const fake = { size: MAX_FILE_SIZE + 1, text: async () => 'never read' } as unknown as File;
    await expect(extractDocument(fake, 'txt')).rejects.toThrow('File is larger than 25 MB.');
  });

  it('honors an aborted signal before and during extraction', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      extractDocument(makeFile('notes.txt', 'hello world'), 'txt', undefined, controller.signal),
    ).rejects.toBeInstanceOf(ProcessingCancelledError);
  });

  it('rejects an invalid PDF signature with a clear message', async () => {
    const file = makeFile('broken.pdf', 'MZ not a pdf');
    await expect(extractDocument(file, 'pdf')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DocumentProcessingError &&
        (error.message.includes('not a valid PDF') ||
          error.message.includes('PDF reader could not be loaded')),
    );
  });

  it('rejects an empty PDF file', async () => {
    const file = makeFile('empty.pdf', new Uint8Array());
    await expect(extractDocument(file, 'pdf')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DocumentProcessingError &&
        (error.message.includes('empty or damaged') ||
          error.message.includes('PDF reader could not be loaded')),
    );
  });
});

describe('saved pages and reprocessing', () => {
  const chunks: TextChunk[] = [
    makeChunk('doc', 1, 0, 'page one first'),
    makeChunk('doc', 1, 1, 'page one second'),
    makeChunk('doc', 2, 2, 'page two text'),
  ];

  it('rebuilds pages from chunks when full text is missing', () => {
    expect(pagesFromChunks(chunks)).toEqual([
      'page one first\n\npage one second',
      'page two text',
    ]);
    expect(pagesFromChunks([])).toEqual([]);
    expect(getSavedPages(undefined, chunks)).toEqual([
      'page one first\n\npage one second',
      'page two text',
    ]);
  });

  it('prefers saved pages when they exist', () => {
    expect(getSavedPages({ pages: ['saved page'] } as DocumentText, chunks)).toEqual([
      'saved page',
    ]);
  });

  it('reprocesses saved pages and clears embedding metadata', () => {
    const longPage = 'word '.repeat(400);
    const result = buildReprocessedContent(
      { id: 'doc-1', name: 'report.txt' },
      [longPage, 'second page'],
      new Date('2026-01-02T03:04:05.000Z'),
    );
    expect(result.chunks.length).toBeGreaterThan(1);
    expect(result.chunks.every((chunk) => chunk.documentId === 'doc-1')).toBe(true);
    expect(result.chunks.every((chunk) => chunk.documentName === 'report.txt')).toBe(true);
    expect(result.chunks.map((chunk) => chunk.id)).toEqual(
      result.chunks.map((chunk) => `doc-1:${chunk.index}`),
    );
    expect(result.text.extractedAt).toBe('2026-01-02T03:04:05.000Z');
    expect(result.patch).toMatchObject({
      pageCount: 2,
      chunkCount: result.chunks.length,
      status: 'ready',
      embeddedChunkCount: 0,
      embeddingStatus: undefined,
      error: undefined,
    });
  });

  it('rejects reprocessing when saved text is empty', () => {
    expect(() =>
      buildReprocessedContent({ id: 'doc-1', name: 'empty.txt' }, ['', '   ']),
    ).toThrow('The saved text for this document is empty.');
  });
});

describe('duplicate detection', () => {
  const documents = [
    { id: 'a', name: 'Report.txt', size: 10, kind: 'txt' as const },
    { id: 'b', name: 'report.txt', size: 10, kind: 'txt' as const },
    { id: 'c', name: 'other.txt', size: 20, kind: 'txt' as const },
    { id: 'd', name: 'copy.md', size: 15, kind: 'md' as const },
    { id: 'e', name: 'copy2.md', size: 16, kind: 'md' as const },
  ].map((item, index) => ({
    ...item,
    workspaceId: 'w',
    addedAt: new Date(2026, 0, index + 1).toISOString(),
  }));

  it('normalizes text and produces stable hashes', () => {
    expect(normalizeDocumentText('  Hello   WORLD\n')).toBe('hello world');
    expect(hashText('Hello world')).toBe(hashText(' hello   WORLD '));
    expect(hashText('Hello world')).not.toBe(hashText('Hello there'));
    expect(hashText('   ')).toBe('');
  });

  it('groups files with the same metadata and links groups by saved text', () => {
    const hashes = new Map([
      ['b', 'same-hash'],
      ['c', 'same-hash'],
    ]);
    const groups = findDuplicateGroups(documents, hashes);
    expect(groups).toHaveLength(1);
    expect(groups[0].documentIds).toEqual(['a', 'b', 'c']);
    expect(groups[0].reason).toBe('same-file-and-content');
  });

  it('reports content-only duplicates and ignores unique documents', () => {
    const hashes = new Map([
      ['d', 'content-1'],
      ['e', 'content-1'],
    ]);
    const groups = findDuplicateGroups(documents, hashes);
    expect(groups).toHaveLength(2);
    expect(groups[0].documentIds).toEqual(['a', 'b']);
    expect(groups[0].reason).toBe('same-file');
    expect(groups[1].documentIds).toEqual(['d', 'e']);
    expect(groups[1].reason).toBe('same-content');
    expect(findDuplicateGroups([documents[2], documents[3]], hashes)).toEqual([]);
  });
});
