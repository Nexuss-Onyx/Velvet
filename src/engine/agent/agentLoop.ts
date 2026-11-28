import { GradeCatalog, SubjectEntry } from '../catalog';
import { BUILTIN_SKILLS } from './builtinSkills';
import { buildSkillPromptSection } from './skillParser';
import { AgentStreamError, consumeAgentResponseStream } from './sseStream';
import {
  LIBRARY_TOOL_DECLARATIONS,
  MarkdownNoteArtifact,
  MAX_TOOL_TEXT_CHARS,
  PdfReadResult,
  searchCatalogEntries,
  validateReadPdfArgs,
} from './tools';

export interface AgentPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
  thought?: boolean;
  thoughtSignature?: string;
}

export interface AgentContent {
  role: 'user' | 'model';
  parts: AgentPart[];
}

export interface AgentApiResponse {
  text: string;
  functionCalls: Array<{ name: string; args?: Record<string, unknown> }>;
  modelContent: AgentContent | null;
}

export interface ChatTurnMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  notes?: MarkdownNoteArtifact[];
  isError?: boolean;
}

export interface AgentStreamPorts {
  onToolActivity?: (toolName: string | null) => void;
  onNote?: (note: MarkdownNoteArtifact) => void;
  onTextDelta?: (delta: string, accumulatedText: string) => void;
  onIterationStart?: () => void;
}

export interface ActivePageContext {
  page: number;
  totalPages: number;
}

export interface SystemInternalInfo {
  selectedBook: {
    id: string;
    grade: string;
    title: string;
    path: string;
  } | null;
  viewerOpen: boolean;
  currentPage: number | null;
  totalPages: number | null;
}

export interface AgentLoopDeps {
  grades: GradeCatalog[];
  contextBook: SubjectEntry | null;
  contextPage?: ActivePageContext | null;
  isViewerOpen?: boolean;
  readPdfPages: (
    path: string,
    startPage: number,
    endPage: number | undefined,
    forceOcr: boolean,
    signal: AbortSignal
  ) => Promise<PdfReadResult>;
  callModel?: (
    payload: {
      systemInstruction: string;
      contents: AgentContent[];
      tools: typeof LIBRARY_TOOL_DECLARATIONS;
    },
    signal: AbortSignal,
    onDelta?: (delta: string, accumulated: string) => void
  ) => Promise<AgentApiResponse>;
}

/**
 * Adapted from pssah4/vault-operator `ToolRepetitionDetector.ts`.
 * Stops identical repeated tool calls from spinning indefinitely.
 */
export class ToolRepetitionDetector {
  private readonly counts = new Map<string, number>();
  private readonly maxRepeats: number;

  constructor(maxRepeats = 2) {
    this.maxRepeats = maxRepeats;
  }

  check(name: string, args: Record<string, unknown> | undefined): boolean {
    const key = `${name}:${JSON.stringify(args ?? {})}`;
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next <= this.maxRepeats;
  }
}

export function trimToolResultText(text: string, maxChars = MAX_TOOL_TEXT_CHARS): string {
  if (text.length <= maxChars) return text;
  const head = text.slice(0, maxChars);
  return `${head}\n\n[truncated ${text.length - maxChars} chars to stay within tool budget]`;
}

export function buildSystemInternalInfo(
  contextBook: SubjectEntry | null,
  contextPage: ActivePageContext | null = null,
  isViewerOpen = false
): SystemInternalInfo {
  return {
    selectedBook: contextBook
      ? {
          id: contextBook.id,
          grade: contextBook.grade,
          title: contextBook.title,
          path: contextBook.path,
        }
      : null,
    viewerOpen: Boolean(contextBook && isViewerOpen),
    currentPage: contextBook && contextPage && contextPage.page > 0 ? contextPage.page : null,
    totalPages:
      contextBook && contextPage && contextPage.totalPages > 0 ? contextPage.totalPages : null,
  };
}

export function buildSystemInstruction(
  contextBook: SubjectEntry | null,
  contextPage: ActivePageContext | null = null,
  isViewerOpen = false
): string {
  const skillBlock = buildSkillPromptSection(BUILTIN_SKILLS);
  const info = buildSystemInternalInfo(contextBook, contextPage, isViewerOpen);
  const pageDetail = info.currentPage
    ? info.totalPages
      ? ` Currently visible / last viewed page: Page ${info.currentPage} of ${info.totalPages} (viewer ${info.viewerOpen ? 'open' : 'closed'}).`
      : ` Currently visible / last viewed page: Page ${info.currentPage} (viewer ${info.viewerOpen ? 'open' : 'closed'}).`
    : '';
  const bookContext = info.selectedBook
    ? `Active textbook context: "${info.selectedBook.grade} — ${info.selectedBook.title}" (path: "${info.selectedBook.path}").${pageDetail} If the user refers to "this book", "the book", "this page", "current page", or asks for notes without specifying another book or page, use this path and page.`
    : 'No textbook is currently open in the viewer. If the user asks about a subject or grade, locate it via search_library.';

  return [
    'You are a focused academic assistant for the Grade 1-12 Digital-Lib textbook archive.',
    bookContext,
    'Use Markdown formatting cleanly in responses. Whenever creating structured study notes, summaries, or outlines for export, call create_markdown_note in addition to briefly summarizing in chat.',
    skillBlock,
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function defaultCallModel(
  payload: {
    systemInstruction: string;
    contents: AgentContent[];
    tools: typeof LIBRARY_TOOL_DECLARATIONS;
  },
  signal: AbortSignal,
  onDelta?: (delta: string, accumulated: string) => void
): Promise<AgentApiResponse> {
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await fetch('/api/agent', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
    });

    if (res.ok) {
      try {
        return await consumeAgentResponseStream(res, { onDelta }, signal);
      } catch (err) {
        if (
          err instanceof AgentStreamError &&
          err.retryable &&
          !err.partialText &&
          attempt < maxAttempts - 1 &&
          !signal.aborted
        ) {
          continue;
        }
        throw err;
      }
    }

    const isRetryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
    if (!isRetryable || attempt === maxAttempts - 1 || signal.aborted) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(errBody?.error || `Request failed (${res.status})`);
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 500 * (attempt + 1));
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
  }

  throw new Error('Request failed');
}

const MAX_AGENT_ITERATIONS = 8;

export async function runAgentTurn(
  history: ChatTurnMessage[],
  userText: string,
  deps: AgentLoopDeps,
  ports: AgentStreamPorts,
  signal: AbortSignal
): Promise<{ text: string; notes: MarkdownNoteArtifact[] }> {
  const contents: AgentContent[] = history
    .filter((m) => !m.isError && m.text.trim().length > 0)
    .slice(-12)
    .map((m) => ({
      role: m.role === 'user' ? 'user' : 'model',
      parts: [{ text: m.text }],
    }));

  contents.push({
    role: 'user',
    parts: [{ text: userText }],
  });

  const systemInstruction = buildSystemInstruction(
    deps.contextBook,
    deps.contextPage ?? null,
    deps.isViewerOpen ?? false
  );
  const callModel = deps.callModel ?? defaultCallModel;
  const repetition = new ToolRepetitionDetector(2);
  const collectedNotes: MarkdownNoteArtifact[] = [];
  let lastText = '';

  try {
    for (let iter = 0; iter < MAX_AGENT_ITERATIONS; iter++) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      ports.onIterationStart?.();
      const response = await callModel(
        {
          systemInstruction,
          contents,
          tools: LIBRARY_TOOL_DECLARATIONS,
        },
        signal,
        (delta, acc) => {
          lastText = acc;
          ports.onTextDelta?.(delta, acc);
        }
      );

      if (response.text) {
        lastText = response.text;
      }

      const calls = response.functionCalls ?? [];
      if (calls.length === 0) {
        return { text: lastText, notes: collectedNotes };
      }

      if (response.modelContent) {
        contents.push(response.modelContent);
      } else {
        contents.push({
          role: 'model',
          parts: calls.map((fc) => ({ functionCall: { name: fc.name, args: fc.args ?? {} } })),
        });
      }

      const responseParts: AgentPart[] = [];

      for (const call of calls) {
        const args = call.args ?? {};
        ports.onToolActivity?.(call.name);

        if (!repetition.check(call.name, args)) {
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: {
                error: 'Repeated identical tool call blocked. Answer using already gathered context or try different arguments.',
              },
            },
          });
          continue;
        }

        if (call.name === 'search_library') {
          const query = typeof args.query === 'string' ? args.query : undefined;
          const grade = args.grade !== undefined ? Number(args.grade) : undefined;
          const results = searchCatalogEntries(
            deps.grades,
            query,
            Number.isFinite(grade) ? grade : undefined
          );
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: {
                count: results.length,
                books: results,
              },
            },
          });
          continue;
        }

        if (call.name === 'read_pdf_pages') {
          const validated = validateReadPdfArgs(args, deps.contextBook);
          if (!validated.ok) {
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: { error: validated.error },
              },
            });
            continue;
          }

          try {
            const pdfResult = await deps.readPdfPages(
              validated.path,
              validated.startPage,
              validated.endPage,
              validated.forceOcr,
              signal
            );
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: {
                  path: pdfResult.path,
                  totalPages: pdfResult.totalPages,
                  startPage: pdfResult.startPage,
                  endPage: pdfResult.endPage,
                  ocrImageCount: pdfResult.ocrImages.length,
                  content: trimToolResultText(pdfResult.formattedText),
                },
              },
            });
            for (const img of pdfResult.ocrImages) {
              responseParts.push({
                text: `Scanned textbook image for Page ${img.pageNum}:`,
              });
              responseParts.push({
                inlineData: {
                  mimeType: img.mimeType,
                  data: img.data,
                },
              });
            }
          } catch (err) {
            if (signal.aborted) throw err;
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: {
                  error: err instanceof Error ? err.message : 'Failed to read PDF pages',
                },
              },
            });
          }
          continue;
        }

        if (call.name === 'create_markdown_note') {
          const title =
            typeof args.title === 'string' && args.title.trim()
              ? args.title.trim()
              : 'Study Note';
          const markdown =
            typeof args.markdown === 'string' ? args.markdown.trim() : '';
          if (!markdown) {
            responseParts.push({
              functionResponse: {
                name: call.name,
                response: { error: 'markdown content is required.' },
              },
            });
            continue;
          }
          const note: MarkdownNoteArtifact = {
            id: `note-${Date.now()}-${collectedNotes.length + 1}`,
            title,
            markdown,
            sourcePath: typeof args.source_path === 'string' ? args.source_path : undefined,
            pages: typeof args.pages === 'string' ? args.pages : undefined,
          };
          collectedNotes.push(note);
          ports.onNote?.(note);
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: { saved: true, title: note.title },
            },
          });
          continue;
        }

        responseParts.push({
          functionResponse: {
            name: call.name,
            response: { error: `Unknown tool: ${call.name}` },
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    return {
      text: lastText || (collectedNotes.length > 0 ? 'Created Markdown note.' : ''),
      notes: collectedNotes,
    };
  } finally {
    ports.onToolActivity?.(null);
  }
}
