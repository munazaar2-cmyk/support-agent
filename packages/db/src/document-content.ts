import { z } from 'zod';

const DocumentFormatSchema = z.enum(['markdown', 'text', 'html']);
export type DocumentFormat = z.infer<typeof DocumentFormatSchema>;

export interface ParsedDocument {
  title: string;
  text: string;
}

export interface DocumentChunk {
  headingPath: string;
  content: string;
  tokenCount: number;
  position: number;
}

interface Section {
  headingPath: string;
  text: string[];
}

const MAX_CHUNK_CHARACTERS = 2000;
const OVERLAP_CHARACTERS = 200;

function decodeHtmlEntities(value: string): string {
  const namedEntities: Readonly<Record<string, string>> = {
    amp: '&',
    apos: "'",
    bull: '•',
    gt: '>',
    hellip: '…',
    nbsp: ' ',
    quot: '"',
    lt: '<',
    mdash: '—',
    ndash: '–',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const point = Number.parseInt(code.slice(2), 16);
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : entity;
    }
    if (code.startsWith('#')) {
      const point = Number.parseInt(code.slice(1), 10);
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : entity;
    }
    return namedEntities[code.toLowerCase()] ?? entity;
  });
}

function htmlToText(html: string): { title: string | null; text: string } {
  const withoutUnsafeContent = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  const titleMatch = withoutUnsafeContent.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const headingText = (value: string): string =>
    decodeHtmlEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const title = titleMatch?.[1] ? headingText(titleMatch[1]) : null;
  const withHeadings = withoutUnsafeContent.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi,
    (_match, level: string, value: string) =>
      `\n${'#'.repeat(Number(level))} ${headingText(value)}\n`,
  );
  const text = decodeHtmlEntities(
    withHeadings
      .replace(/<\/(p|div|li|tr|section|article|main|header|footer|br|hr)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n'),
  ).trim();
  const firstHeading = text.match(/^#{1,6}\s+(.+)$/m)?.[1]?.trim() ?? null;
  return { title: title || firstHeading, text };
}

export function parseDocument(
  rawContent: string,
  format: DocumentFormat,
  fallbackTitle: string,
): ParsedDocument {
  const validatedFormat = DocumentFormatSchema.parse(format);
  const validatedTitle = z.string().trim().min(1).parse(fallbackTitle);
  let text = rawContent;
  let documentTitle: string | null = null;
  if (validatedFormat === 'html') {
    const parsedHtml = htmlToText(rawContent);
    text = parsedHtml.text;
    documentTitle = parsedHtml.title;
  }
  const firstHeading = text.match(/^#{1,6}\s+(.+)$/m)?.[1]?.trim() ?? null;
  return {
    title: documentTitle ?? firstHeading ?? validatedTitle,
    text: text.trim(),
  };
}

function buildHeadingPath(headings: readonly { level: number; title: string }[]): string {
  return headings.map(heading => heading.title).join(' > ');
}

function parseSections(text: string): Section[] {
  const sections: Section[] = [];
  const headings: Array<{ level: number; title: string }> = [];
  let current: Section = { headingPath: '', text: [] };
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match?.[1] && match[2]) {
      if (current.text.some(part => part.trim().length > 0)) {
        sections.push(current);
      }
      const level = match[1].length;
      headings.length = level - 1;
      headings[level - 1] = { level, title: match[2].trim() };
      current = { headingPath: buildHeadingPath(headings), text: [] };
      continue;
    }
    current.text.push(line);
  }
  if (current.text.some(part => part.trim().length > 0)) {
    sections.push(current);
  }
  if (sections.length === 0 && text.trim()) {
    sections.push({ headingPath: '', text: [text.trim()] });
  }
  return sections;
}

function chunkSection(section: Section, startPosition: number): DocumentChunk[] {
  const words = section.text.join('\n').trim().split(/\s+/).filter(Boolean);
  const chunks: DocumentChunk[] = [];
  let pending: string[] = [];
  let position = startPosition;

  const save = (): void => {
    const content = pending.join(' ').trim();
    if (!content) {
      return;
    }
    chunks.push({
      headingPath: section.headingPath,
      content,
      tokenCount: Math.max(1, Math.ceil([...content].length / 4)),
      position,
    });
    position += 1;
    const overlap: string[] = [];
    let overlapLength = 0;
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const word = pending[index];
      if (word === undefined || overlapLength + word.length + (overlap.length ? 1 : 0) > OVERLAP_CHARACTERS) {
        break;
      }
      overlap.unshift(word);
      overlapLength += word.length + (overlap.length > 1 ? 1 : 0);
    }
    pending = overlap;
  };

  for (const word of words) {
    if (word.length > MAX_CHUNK_CHARACTERS) {
      if (pending.length > 0) {
        save();
        pending = [];
      }
      for (let offset = 0; offset < word.length; offset += MAX_CHUNK_CHARACTERS) {
        pending = [word.slice(offset, offset + MAX_CHUNK_CHARACTERS)];
        save();
        pending = [];
      }
      continue;
    }
    const candidateLength = pending.join(' ').length + (pending.length > 0 ? 1 : 0) + word.length;
    if (candidateLength > MAX_CHUNK_CHARACTERS) {
      save();
    }
    pending.push(word);
  }
  if (pending.length > 0) {
    const finalText = pending.join(' ').trim();
    if (finalText) {
      chunks.push({
        headingPath: section.headingPath,
        content: finalText,
        tokenCount: Math.max(1, Math.ceil([...finalText].length / 4)),
        position,
      });
    }
  }
  return chunks;
}

export function chunkDocument(text: string): DocumentChunk[] {
  const validatedText = z.string().parse(text);
  const chunks: DocumentChunk[] = [];
  for (const section of parseSections(validatedText)) {
    chunks.push(...chunkSection(section, chunks.length));
  }
  return chunks;
}

export const documentChunkLimits = {
  targetTokens: MAX_CHUNK_CHARACTERS / 4,
  overlapTokens: OVERLAP_CHARACTERS / 4,
} as const;
