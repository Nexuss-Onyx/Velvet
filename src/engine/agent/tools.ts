import { GradeCatalog, isValidLibraryPath, SubjectEntry } from '../catalog';

export const MAX_PAGES_PER_READ = 6;
export const OCR_TEXT_DENSITY_THRESHOLD = 40;
export const MAX_TOOL_TEXT_CHARS = 32_000;

export interface AgentToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface MarkdownNoteArtifact {
  id: string;
  title: string;
  markdown: string;
  sourcePath?: string;
  pages?: string;
}

export interface ExtractedPageData {
  pageNum: number;
  text: string;
  ocrImageBase64?: string;
}

export interface PdfReadResult {
  path: string;
  totalPages: number;
  startPage: number;
  endPage: number;
  formattedText: string;
  ocrImages: Array<{ pageNum: number; mimeType: 'image/jpeg'; data: string }>;
}

export const LIBRARY_TOOL_DECLARATIONS: AgentToolDeclaration[] = [
  {
    name: 'search_library',
    description:
      'Search the Grade 1-12 Digital-Lib textbook catalog by subject name, grade number, or keyword to find exact PDF paths.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Subject or keyword query (e.g., "Biology", "Mathematics", "Physics"). Optional if grade is provided.',
        },
        grade: {
          type: 'INTEGER',
          description: 'Optional Grade number from 1 to 12.',
        },
      },
    },
  },
  {
    name: 'read_pdf_pages',
    description:
      'Lazily stream and read a small page range (1-based, inclusive, max 6 pages per call) from a textbook PDF. Automatically captures JPEG images for scanned/image-based pages for visual OCR.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Exact library path such as "Source/System/Grade 9/Biology.pdf".',
        },
        start_page: {
          type: 'INTEGER',
          description: '1-based start page number.',
        },
        end_page: {
          type: 'INTEGER',
          description: '1-based inclusive end page number (defaults to start_page; capped to 6 pages per call).',
        },
        force_ocr: {
          type: 'BOOLEAN',
          description: 'Set true if embedded text looks garbled or incomplete and visual page rendering is needed.',
        },
      },
      required: ['path', 'start_page'],
    },
  },
  {
    name: 'create_markdown_note',
    description:
      'Create a downloadable, structured Markdown study note artifact in the chat interface.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: {
          type: 'STRING',
          description: 'Clear note title (e.g., "Grade 9 Biology — Cell Structure").',
        },
        markdown: {
          type: 'STRING',
          description: 'Full Markdown content including headings, bullet points, formulas, and Page citations.',
        },
        source_path: {
          type: 'STRING',
          description: 'Optional textbook path referenced by this note.',
        },
        pages: {
          type: 'STRING',
          description: 'Optional page range covered (e.g., "12-18").',
        },
      },
      required: ['title', 'markdown'],
    },
  },
];

export function shouldUseOcrFallback(extractedText: string, forceOcr = false): boolean {
  if (forceOcr) return true;
  const meaningfulChars = extractedText.replace(/\s+/g, '').length;
  return meaningfulChars < OCR_TEXT_DENSITY_THRESHOLD;
}

export function clampPageRange(
  startPageRaw: number,
  endPageRaw: number | undefined,
  totalPages: number,
  maxSpan = MAX_PAGES_PER_READ
): { startPage: number; endPage: number; truncatedBySpan: boolean } {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const rawStart = Number.isFinite(startPageRaw) ? Math.floor(startPageRaw) : 1;
  const startPage = Math.max(1, Math.min(safeTotal, rawStart));
  const rawEnd =
    endPageRaw !== undefined && Number.isFinite(endPageRaw)
      ? Math.floor(endPageRaw)
      : startPage;
  const clampedEnd = Math.max(startPage, Math.min(safeTotal, rawEnd));
  const maxAllowedEnd = Math.min(safeTotal, startPage + Math.max(1, maxSpan) - 1);
  const endPage = Math.min(clampedEnd, maxAllowedEnd);
  return {
    startPage,
    endPage,
    truncatedBySpan: clampedEnd > maxAllowedEnd,
  };
}

export function formatExtractedPdfPages(
  pages: ExtractedPageData[],
  totalPages: number,
  truncatedBySpan = false
): string {
  const blocks: string[] = [];
  for (const p of pages) {
    const cleanText = p.text.replace(/\s+/g, ' ').trim();
    if (cleanText) {
      const note = p.ocrImageBase64 ? ' [visual OCR image attached]' : '';
      blocks.push(`## Page ${p.pageNum}${note}\n\n${cleanText}`);
    } else if (p.ocrImageBase64) {
      blocks.push(
        `## Page ${p.pageNum}\n\n(Scanned/image-based page — JPEG image attached in this turn for visual OCR reading.)`
      );
    } else {
      blocks.push(`## Page ${p.pageNum}\n\n(Blank or unreadable page.)`);
    }
  }
  if (truncatedBySpan && pages.length > 0) {
    const last = pages[pages.length - 1].pageNum;
    blocks.push(
      `(Read capped at ${MAX_PAGES_PER_READ} pages per call through Page ${last} of ${totalPages}. Call read_pdf_pages again for later pages.)`
    );
  }
  return blocks.join('\n\n');
}

export function searchCatalogEntries(
  grades: GradeCatalog[],
  query?: string,
  gradeFilter?: number
): Array<{ grade: string; title: string; path: string }> {
  const q = (query ?? '').trim().toLowerCase();
  const matches: Array<{ grade: string; title: string; path: string }> = [];

  for (const group of grades) {
    if (gradeFilter !== undefined && group.gradeNumber !== gradeFilter) {
      continue;
    }
    for (const subject of group.subjects) {
      if (!q) {
        matches.push({ grade: subject.grade, title: subject.title, path: subject.path });
      } else {
        const hay = `${subject.grade} ${subject.title} ${subject.fileName}`.toLowerCase();
        if (hay.includes(q)) {
          matches.push({ grade: subject.grade, title: subject.title, path: subject.path });
        }
      }
    }
  }

  return matches.slice(0, 30);
}

export function validateReadPdfArgs(
  args: Record<string, unknown>,
  activeBook?: SubjectEntry | null
): { ok: true; path: string; startPage: number; endPage?: number; forceOcr: boolean } | { ok: false; error: string } {
  const rawPath =
    typeof args.path === 'string' && args.path.trim().length > 0
      ? args.path.trim()
      : activeBook?.path ?? '';
  if (!isValidLibraryPath(rawPath)) {
    return { ok: false, error: `Invalid or unknown library PDF path: "${rawPath}"` };
  }
  const startRaw = Number(args.start_page ?? 1);
  if (!Number.isFinite(startRaw) || startRaw < 1) {
    return { ok: false, error: 'start_page must be a positive integer.' };
  }
  const endRaw = args.end_page !== undefined ? Number(args.end_page) : undefined;
  if (endRaw !== undefined && (!Number.isFinite(endRaw) || endRaw < 1)) {
    return { ok: false, error: 'end_page must be a positive integer.' };
  }
  return {
    ok: true,
    path: rawPath,
    startPage: Math.floor(startRaw),
    endPage: endRaw !== undefined ? Math.floor(endRaw) : undefined,
    forceOcr: Boolean(args.force_ocr),
  };
}
