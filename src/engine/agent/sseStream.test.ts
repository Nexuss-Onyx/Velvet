import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentStreamError,
  consumeAgentResponseStream,
  extractNonThoughtText,
  formatSseEvent,
  mergeStreamedModelParts,
  parseSseBuffer,
} from './sseStream';

function makeChunkedSseResponse(chunks: string[], contentType = 'text/event-stream; charset=utf-8'): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': contentType },
  });
}

test('parseSseBuffer handles split frames, CRLF delimiters, and keepalive comments', () => {
  const raw =
    ': keepalive\r\n\r\n' +
    'data: {"type":"delta","text":"Hello "}\r\n\r\n' +
    'data: {"type":"delta",\n' +
    'data: "text":"world"}\n\n' +
    'data: {"type":"done","text":"Hello world"';

  const first = parseSseBuffer(raw);
  assert.equal(first.events.length, 2);
  assert.deepEqual(first.events[0], { type: 'delta', text: 'Hello ' });
  assert.deepEqual(first.events[1], { type: 'delta', text: 'world' });
  assert.equal(first.rest, 'data: {"type":"done","text":"Hello world"');

  const second = parseSseBuffer(`${first.rest},"functionCalls":[],"modelContent":null}\n\n`);
  assert.equal(second.events.length, 1);
  assert.equal(second.events[0].type, 'done');
  assert.equal(second.rest, '');
});

test('mergeStreamedModelParts coalesces adjacent text while keeping thoughtSignature and functionCall', () => {
  let parts = mergeStreamedModelParts([], [{ text: 'Checking ', thought: true }]);
  parts = mergeStreamedModelParts(parts, [{ text: 'book.', thought: true }]);
  parts = mergeStreamedModelParts(parts, [
    { functionCall: { name: 'read_pdf_pages', args: { start_page: 1 } }, thoughtSignature: 'sig-1' },
  ]);
  parts = mergeStreamedModelParts(parts, [{ text: 'First ' }]);
  parts = mergeStreamedModelParts(parts, [{ text: 'answer.' }]);

  assert.equal(parts.length, 3);
  assert.deepEqual(parts[0], { text: 'Checking book.', thought: true });
  assert.equal(parts[1].thoughtSignature, 'sig-1');
  assert.equal(parts[1].functionCall?.name, 'read_pdf_pages');
  assert.deepEqual(parts[2], { text: 'First answer.' });
  assert.equal(extractNonThoughtText(parts), 'First answer.');
});

test('consumeAgentResponseStream streams deltas across arbitrary byte splits and returns final done payload', async () => {
  const fullStream =
    formatSseEvent({ type: 'delta', text: 'Photosynthesis ' }) +
    ': keepalive\n\n' +
    formatSseEvent({ type: 'delta', text: 'converts light.' }) +
    formatSseEvent({
      type: 'done',
      text: 'Photosynthesis converts light.',
      functionCalls: [],
      modelContent: { role: 'model', parts: [{ text: 'Photosynthesis converts light.' }] },
    });

  // Split into awkward 7-byte slices to stress buffer boundary handling
  const slices: string[] = [];
  for (let i = 0; i < fullStream.length; i += 7) {
    slices.push(fullStream.slice(i, i + 7));
  }

  const receivedDeltas: string[] = [];
  const res = makeChunkedSseResponse(slices);
  const controller = new AbortController();

  const final = await consumeAgentResponseStream(
    res,
    {
      onDelta: (_delta, acc) => receivedDeltas.push(acc),
    },
    controller.signal
  );

  assert.deepEqual(receivedDeltas, ['Photosynthesis ', 'Photosynthesis converts light.']);
  assert.equal(final.text, 'Photosynthesis converts light.');
  assert.equal(final.functionCalls.length, 0);
});

test('consumeAgentResponseStream preserves partialText on mid-stream error and supports JSON fallback', async () => {
  const errStream =
    formatSseEvent({ type: 'delta', text: 'Partial answer ' }) +
    formatSseEvent({ type: 'error', error: 'Upstream reset', retryable: true, partial: true });

  await assert.rejects(
    () =>
      consumeAgentResponseStream(
        makeChunkedSseResponse([errStream]),
        {},
        new AbortController().signal
      ),
    (err: unknown) => {
      assert.ok(err instanceof AgentStreamError);
      assert.equal(err.partialText, 'Partial answer ');
      assert.equal(err.retryable, true);
      return true;
    }
  );

  const jsonRes = new Response(
    JSON.stringify({ text: 'JSON fallback', functionCalls: [], modelContent: null }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
  const out = await consumeAgentResponseStream(jsonRes, {}, new AbortController().signal);
  assert.equal(out.text, 'JSON fallback');
});
