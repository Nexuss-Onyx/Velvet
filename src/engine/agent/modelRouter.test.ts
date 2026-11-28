import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGeminiError,
  GEMINI_MODEL_PRIORITY,
  GeminiModelRouter,
  sanitizeContentsForModel,
} from './modelRouter';

test('GEMINI_MODEL_PRIORITY places latest 500 RPD models first followed by 20 RPD models', () => {
  assert.equal(GEMINI_MODEL_PRIORITY[0].id, 'gemini-3.5-flash-lite');
  assert.equal(GEMINI_MODEL_PRIORITY[0].rpdLimit, 500);
  assert.equal(GEMINI_MODEL_PRIORITY[1].id, 'gemini-3.1-flash-lite');
  assert.equal(GEMINI_MODEL_PRIORITY[1].rpdLimit, 500);

  const ids = GEMINI_MODEL_PRIORITY.map((m) => m.id);
  assert.deepEqual(ids, [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
  ]);
});

test('GeminiModelRouter falls back across 429, 503, and 404 errors without failing', async () => {
  let clock = 1_000_000;
  const router = new GeminiModelRouter({
    now: () => clock,
    sleep: async () => {},
  });

  const tried: string[] = [];
  const res = await router.execute(async (model) => {
    tried.push(model.id);
    if (model.id === 'gemini-3.5-flash-lite') {
      throw new Error('429 RESOURCE_EXHAUSTED: Rate limit exceeded');
    }
    if (model.id === 'gemini-3.1-flash-lite') {
      throw new Error('503 UNAVAILABLE: Model under high demand');
    }
    if (model.id === 'gemini-4-hydrogen') {
      throw new Error('404 NOT_FOUND: model not enabled');
    }
    return `ok:${model.id}`;
  });

  assert.equal(res.result, 'ok:gemini-3.8-flash');
  assert.equal(res.modelUsed, 'gemini-3.8-flash');
  assert.deepEqual(tried, [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
  ]);

  // Subsequent call skips models still in cooldown and goes straight to healthy model
  const nextTried: string[] = [];
  const nextRes = await router.execute(async (model) => {
    nextTried.push(model.id);
    return `ok:${model.id}`;
  });
  assert.equal(nextRes.modelUsed, 'gemini-3.8-flash');
  assert.deepEqual(nextTried, ['gemini-3.8-flash']);

  // After cooldown expires, 500 RPD primary model is preferred again
  clock += 6 * 60_000;
  const recovered = await router.execute(async (model) => `ok:${model.id}`);
  assert.equal(recovered.modelUsed, 'gemini-3.5-flash-lite');
});

test('GeminiModelRouter proactively spills over when primary RPM limit is reached', async () => {
  const clock = 5_000_000;
  const router = new GeminiModelRouter({
    now: () => clock,
    sleep: async () => {},
  });

  // gemini-3.5-flash-lite has rpmLimit = 15
  for (let i = 0; i < 15; i++) {
    const r = await router.execute(async (m) => m.id);
    assert.equal(r.modelUsed, 'gemini-3.5-flash-lite');
  }

  // 16th request within 60s should proactively route to gemini-3.1-flash-lite before hitting 429
  const spillover = await router.execute(async (m) => m.id);
  assert.equal(spillover.modelUsed, 'gemini-3.1-flash-lite');
});

test('classifyGeminiError distinguishes fatal auth from retryable rate-limit and transient errors', () => {
  const auth = classifyGeminiError(new Error('API_KEY_INVALID'), 400);
  assert.equal(auth.retryable, false);
  assert.equal(auth.kind, 'fatal_auth');

  const rpd = classifyGeminiError(new Error('RESOURCE_EXHAUSTED: RequestsPerDay limit'), 429);
  assert.equal(rpd.retryable, true);
  assert.equal(rpd.kind, 'rate_limit');
  if (rpd.kind === 'rate_limit') {
    assert.equal(rpd.isDaily, true);
    assert.equal(rpd.cooldownMs, 15 * 60_000);
  }
});

test('sanitizeContentsForModel strips thought parts for Gemini 2.5 fallback models', () => {
  const input = [
    {
      role: 'model',
      parts: [
        { text: 'internal reasoning', thought: true },
        { functionCall: { name: 'search_library', args: {} }, thoughtSignature: 'sig123' },
      ],
    },
  ];
  const kept = sanitizeContentsForModel(input, true) as typeof input;
  assert.equal(kept[0].parts.length, 2);

  const stripped = sanitizeContentsForModel(input, false) as typeof input;
  assert.equal(stripped[0].parts.length, 1);
  assert.equal('thoughtSignature' in stripped[0].parts[0], false);
});
