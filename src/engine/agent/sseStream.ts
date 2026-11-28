import type { AgentApiResponse, AgentContent, AgentPart } from './agentLoop';

export type AgentSseEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      text: string;
      functionCalls: Array<{ name: string; args?: Record<string, unknown> }>;
      modelContent: AgentContent | null;
      model?: string;
    }
  | {
      type: 'error';
      error: string;
      retryable?: boolean;
      partial?: boolean;
    };

export class AgentStreamError extends Error {
  readonly partialText: string;
  readonly retryable: boolean;

  constructor(message: string, partialText = '', retryable = false) {
    super(message);
    this.name = 'AgentStreamError';
    this.partialText = partialText;
    this.retryable = retryable;
  }
}

export function formatSseEvent(event: AgentSseEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export function parseSseBuffer(buffer: string): {
  events: AgentSseEvent[];
  rest: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: AgentSseEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') continue;

    try {
      const parsed = JSON.parse(payload) as AgentSseEvent;
      if (parsed && typeof parsed === 'object' && 'type' in parsed) {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed/truncated SSE frame safely
    }
  }

  return { events, rest };
}

function clonePart(part: AgentPart): AgentPart {
  return {
    ...(part.text !== undefined ? { text: part.text } : {}),
    ...(part.inlineData ? { inlineData: { ...part.inlineData } } : {}),
    ...(part.functionCall
      ? {
          functionCall: {
            name: part.functionCall.name,
            args: part.functionCall.args ? { ...part.functionCall.args } : undefined,
          },
        }
      : {}),
    ...(part.functionResponse
      ? {
          functionResponse: {
            name: part.functionResponse.name,
            response: { ...part.functionResponse.response },
          },
        }
      : {}),
    ...(part.thought !== undefined ? { thought: part.thought } : {}),
    ...(part.thoughtSignature !== undefined
      ? { thoughtSignature: part.thoughtSignature }
      : {}),
  };
}

/**
 * Merges streamed Gemini candidate parts into a coherent final `parts` array,
 * coalescing adjacent plain text parts while keeping thought signatures and
 * function calls intact.
 */
export function mergeStreamedModelParts(
  accumulated: AgentPart[],
  incoming: AgentPart[]
): AgentPart[] {
  const next = [...accumulated];
  for (const rawPart of incoming) {
    if (!rawPart || typeof rawPart !== 'object') continue;
    const part = clonePart(rawPart);
    const prev = next[next.length - 1];

    const isPlainText =
      typeof part.text === 'string' &&
      !part.thought &&
      !part.thoughtSignature &&
      !part.functionCall &&
      !part.inlineData;

    const prevIsPlainText =
      prev &&
      typeof prev.text === 'string' &&
      !prev.thought &&
      !prev.thoughtSignature &&
      !prev.functionCall &&
      !prev.inlineData;

    if (isPlainText && prevIsPlainText) {
      prev.text = `${prev.text ?? ''}${part.text ?? ''}`;
      continue;
    }

    const isPlainThought =
      typeof part.text === 'string' &&
      part.thought === true &&
      !part.thoughtSignature &&
      !part.functionCall;

    const prevIsPlainThought =
      prev &&
      typeof prev.text === 'string' &&
      prev.thought === true &&
      !prev.thoughtSignature &&
      !prev.functionCall;

    if (isPlainThought && prevIsPlainThought) {
      prev.text = `${prev.text ?? ''}${part.text ?? ''}`;
      continue;
    }

    next.push(part);
  }
  return next;
}

export function extractNonThoughtText(
  parts: AgentPart[] | undefined,
  fallbackText?: string
): string {
  if (Array.isArray(parts) && parts.length > 0) {
    const joined = parts
      .filter((p) => typeof p?.text === 'string' && !p.thought)
      .map((p) => p.text ?? '')
      .join('');
    if (joined.length > 0) return joined;
  }
  return typeof fallbackText === 'string' ? fallbackText : '';
}

export async function consumeAgentResponseStream(
  response: Response,
  handlers: {
    onDelta?: (delta: string, accumulated: string) => void;
  },
  signal: AbortSignal
): Promise<AgentApiResponse> {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const json = (await response.json()) as AgentApiResponse;
    if (json.text) {
      handlers.onDelta?.(json.text, json.text);
    }
    return json;
  }

  if (!response.body) {
    throw new AgentStreamError('Streaming response body unavailable.', '', true);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let accumulatedText = '';
  let doneEvent: Extract<AgentSseEvent, { type: 'done' }> | null = null;

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const processEvents = (events: AgentSseEvent[]) => {
    for (const ev of events) {
      if (ev.type === 'delta') {
        if (ev.text) {
          accumulatedText += ev.text;
          handlers.onDelta?.(ev.text, accumulatedText);
        }
      } else if (ev.type === 'done') {
        doneEvent = ev;
      } else if (ev.type === 'error') {
        throw new AgentStreamError(
          ev.error || 'Streaming interrupted.',
          accumulatedText,
          Boolean(ev.retryable)
        );
      }
    }
  };

  try {
    while (true) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.rest;
      processEvents(parsed.events);
      if (doneEvent) break;
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const trailing = parseSseBuffer(`${buffer}\n\n`);
      processEvents(trailing.events);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Already released or cancelled
    }
  }

  if (doneEvent) {
    const finalDone = doneEvent as Extract<AgentSseEvent, { type: 'done' }>;
    const finalText = finalDone.text || accumulatedText;
    if (!accumulatedText && finalText) {
      handlers.onDelta?.(finalText, finalText);
    }
    return {
      text: finalText,
      functionCalls: finalDone.functionCalls ?? [],
      modelContent: finalDone.modelContent ?? null,
    };
  }

  if (accumulatedText.length > 0) {
    return {
      text: accumulatedText,
      functionCalls: [],
      modelContent: {
        role: 'model',
        parts: [{ text: accumulatedText }],
      },
    };
  }

  throw new AgentStreamError('Stream closed unexpectedly before completion.', '', true);
}
