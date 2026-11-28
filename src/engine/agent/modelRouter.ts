export interface GeminiModelSpec {
  id: string;
  rpmLimit: number;
  rpdLimit: number;
  supportsThinkingLevel: boolean;
  preferredThinkingLevel?: 'LOW';
}

/**
 * Ordered priority list derived from Gemini rate limits:
 * 1. Latest 500 RPD models (highest daily & per-minute quota)
 * 2. Latest 20 RPD models (newest to oldest)
 * 3. Legacy 20 RPD fallback models
 */
export const GEMINI_MODEL_PRIORITY: readonly GeminiModelSpec[] = [
  {
    id: 'gemini-3.5-flash-lite',
    rpmLimit: 15,
    rpdLimit: 500,
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    rpmLimit: 15,
    rpdLimit: 500,
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-4-hydrogen',
    rpmLimit: 5,
    rpdLimit: 20,
    supportsThinkingLevel: true,
    preferredThinkingLevel: 'LOW',
  },
  {
    id: 'gemini-3.8-flash',
    rpmLimit: 5,
    rpdLimit: 20,
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-3.6-flash',
    rpmLimit: 5,
    rpdLimit: 20,
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-3-flash-preview',
    rpmLimit: 5,
    rpdLimit: 20,
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-2.5-flash-lite',
    rpmLimit: 10,
    rpdLimit: 20,
    supportsThinkingLevel: false,
  },
  {
    id: 'gemini-2.5-flash',
    rpmLimit: 5,
    rpdLimit: 20,
    supportsThinkingLevel: false,
  },
];

export type ErrorClassification =
  | { kind: 'fatal_auth'; retryable: false; message: string }
  | { kind: 'rate_limit'; retryable: true; isDaily: boolean; cooldownMs: number; message: string }
  | { kind: 'transient'; retryable: true; cooldownMs: number; message: string }
  | { kind: 'model_unavailable'; retryable: true; cooldownMs: number; message: string };

export function extractCleanGeminiError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Agent request failed';
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    // Not nested JSON
  }
  return raw;
}

function extractNumericStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const record = err as Record<string, unknown>;
  for (const key of ['status', 'code', 'statusCode']) {
    const val = record[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && /^\d{3}$/.test(val)) return Number(val);
  }
  return null;
}

function parseRetryAfterMs(message: string): number | null {
  const secMatch = message.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(Math.ceil(secs * 1000), 120_000);
    }
  }
  return null;
}

export function classifyGeminiError(err: unknown, explicitStatus?: number): ErrorClassification {
  const status = explicitStatus ?? extractNumericStatus(err);
  const message = extractCleanGeminiError(err);

  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|invalid api key|unauthorized/i.test(
      message
    )
  ) {
    return { kind: 'fatal_auth', retryable: false, message };
  }

  if (
    status === 429 ||
    /429|RESOURCE_EXHAUSTED|rate[\s_-]*limit|too many requests|quota|exceeded/i.test(message)
  ) {
    const isDaily = /per[\s_-]*day|daily|rpd|requestsperday/i.test(message);
    const parsedRetry = parseRetryAfterMs(message);
    return {
      kind: 'rate_limit',
      retryable: true,
      isDaily,
      cooldownMs: isDaily ? 15 * 60_000 : parsedRetry ?? 62_000,
      message,
    };
  }

  if (
    status === 404 ||
    (status === 400 && /model|thinking|thought|signature|unsupported|not found/i.test(message)) ||
    /404|NOT_FOUND|not found|not supported for generateContent|unknown model|unsupported parameter/i.test(
      message
    )
  ) {
    return {
      kind: 'model_unavailable',
      retryable: true,
      cooldownMs: 5 * 60_000,
      message,
    };
  }

  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /500|502|503|504|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|high demand|overloaded|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
      message
    )
  ) {
    return {
      kind: 'transient',
      retryable: true,
      cooldownMs: 15_000,
      message,
    };
  }

  // Unknown non-auth error: allow fallback to another model just in case
  return {
    kind: 'transient',
    retryable: true,
    cooldownMs: 10_000,
    message,
  };
}

interface ModelUsageState {
  recentTimestamps: number[];
  dailyTimestamps: number[];
  cooldownUntil: number;
}

export interface RouterOptions {
  models?: readonly GeminiModelSpec[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxFallbackWaitMs?: number;
}

export class GeminiModelRouter {
  private readonly models: readonly GeminiModelSpec[];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxFallbackWaitMs: number;
  private readonly state = new Map<string, ModelUsageState>();

  constructor(options: RouterOptions = {}) {
    this.models = options.models ?? GEMINI_MODEL_PRIORITY;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxFallbackWaitMs = options.maxFallbackWaitMs ?? 2500;
  }

  private getState(modelId: string): ModelUsageState {
    let entry = this.state.get(modelId);
    if (!entry) {
      entry = { recentTimestamps: [], dailyTimestamps: [], cooldownUntil: 0 };
      this.state.set(modelId, entry);
    }
    return entry;
  }

  private pruneAndGetCounts(model: GeminiModelSpec, ts: number): { rpm: number; rpd: number; cooldownUntil: number } {
    const entry = this.getState(model.id);
    const minuteAgo = ts - 60_000;
    const dayAgo = ts - 86_400_000;
    entry.recentTimestamps = entry.recentTimestamps.filter((t) => t > minuteAgo);
    entry.dailyTimestamps = entry.dailyTimestamps.filter((t) => t > dayAgo);
    return {
      rpm: entry.recentTimestamps.length,
      rpd: entry.dailyTimestamps.length,
      cooldownUntil: entry.cooldownUntil,
    };
  }

  /**
   * Returns ordered candidate models:
   * 1. Healthy models with remaining RPM & RPD capacity, strictly in priority order
   * 2. Cooled/throttled models sorted by earliest cooldown expiry as final safety net
   */
  getOrderedCandidates(): GeminiModelSpec[] {
    const ts = this.now();
    const ready: GeminiModelSpec[] = [];
    const deferred: Array<{ spec: GeminiModelSpec; cooldownUntil: number }> = [];

    for (const spec of this.models) {
      const counts = this.pruneAndGetCounts(spec, ts);
      const inCooldown = counts.cooldownUntil > ts;
      const atRpmCap = counts.rpm >= spec.rpmLimit;
      const atRpdCap = counts.rpd >= spec.rpdLimit;

      if (!inCooldown && !atRpmCap && !atRpdCap) {
        ready.push(spec);
      } else {
        const effectiveReadyAt = inCooldown
          ? counts.cooldownUntil
          : ts + 5_000;
        deferred.push({ spec, cooldownUntil: effectiveReadyAt });
      }
    }

    deferred.sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    return [...ready, ...deferred.map((d) => d.spec)];
  }

  recordAttempt(modelId: string): void {
    const ts = this.now();
    const entry = this.getState(modelId);
    entry.recentTimestamps.push(ts);
    entry.dailyTimestamps.push(ts);
  }

  markCooldown(modelId: string, cooldownMs: number): void {
    const ts = this.now();
    const entry = this.getState(modelId);
    entry.cooldownUntil = Math.max(entry.cooldownUntil, ts + cooldownMs);
  }

  clearCooldown(modelId: string): void {
    const entry = this.getState(modelId);
    entry.cooldownUntil = 0;
  }

  async execute<T>(
    runner: (model: GeminiModelSpec) => Promise<T>,
    classifyError?: (err: unknown) => ErrorClassification
  ): Promise<{ result: T; modelUsed: string; attempts: number }> {
    const candidates = this.getOrderedCandidates();
    let lastErr: unknown;
    let attempts = 0;

    for (let i = 0; i < candidates.length; i++) {
      const spec = candidates[i];
      const ts = this.now();
      const entry = this.getState(spec.id);

      // If all ready models were exhausted and we are entering deferred fallback,
      // apply a brief bounded pause before retrying a cooled model.
      if (i > 0 && entry.cooldownUntil > ts) {
        const waitMs = Math.min(entry.cooldownUntil - ts, Math.min(400 * i, this.maxFallbackWaitMs));
        if (waitMs > 0) {
          await this.sleep(waitMs);
        }
      }

      attempts++;
      this.recordAttempt(spec.id);

      try {
        const result = await runner(spec);
        this.clearCooldown(spec.id);
        return { result, modelUsed: spec.id, attempts };
      } catch (err) {
        lastErr = err;
        const info = classifyError ? classifyError(err) : classifyGeminiError(err);
        if (!info.retryable) {
          throw err;
        }
        this.markCooldown(spec.id, info.cooldownMs);
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('All Gemini models are currently unavailable.');
  }
}

/**
 * Strips Gemini 3/4 thinking metadata when falling back to older models
 * that do not accept thought parts.
 */
export function sanitizeContentsForModel(
  contents: unknown[],
  supportsThinkingLevel: boolean
): unknown[] {
  if (supportsThinkingLevel) return contents;
  return contents.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const msg = item as { role?: string; parts?: Array<Record<string, unknown>> };
    if (!Array.isArray(msg.parts)) return item;
    const filteredParts = msg.parts
      .filter((part) => !part?.thought)
      .map((part) => {
        if (!part || typeof part !== 'object' || !('thoughtSignature' in part)) {
          return part;
        }
        const { thoughtSignature: _dropped, ...rest } = part;
        return rest;
      });
    return {
      ...msg,
      parts: filteredParts.length > 0 ? filteredParts : [{ text: ' ' }],
    };
  });
}
