import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPagerWasmBytes,
  computeMissingBlockRanges,
  computePageSchedule,
  createWasmBlockDirectory,
} from './wasmPager';

test('buildPagerWasmBytes emits valid WebAssembly binary', () => {
  const bytes = buildPagerWasmBytes();
  assert.equal(WebAssembly.validate(bytes as unknown as BufferSource), true);
});

test('WASM block directory tracks residency and evicts LRU blocks accurately', async () => {
  const dir = await createWasmBlockDirectory(3);
  assert.equal(dir.isWasmBacked, true);
  assert.equal(dir.residentCount(), 0);
  assert.equal(dir.residentBytes(), 0);

  assert.equal(dir.touchBlock(10, 65536, 1), -1);
  assert.equal(dir.touchBlock(11, 65536, 2), -1);
  assert.equal(dir.touchBlock(12, 32768, 3), -1);
  assert.equal(dir.residentCount(), 3);
  assert.equal(dir.residentBytes(), 65536 + 65536 + 32768);

  // Touch block 10 again with newer tick -> block 11 becomes LRU
  assert.equal(dir.touchBlock(10, 65536, 4), -1);
  assert.equal(dir.hasBlock(10), true);
  assert.equal(dir.hasBlock(11), true);

  // Inserting block 13 must evict block 11
  const evicted = dir.touchBlock(13, 16384, 5);
  assert.equal(evicted, 11);
  assert.equal(dir.hasBlock(11), false);
  assert.equal(dir.hasBlock(13), true);
  assert.equal(dir.residentCount(), 3);
  assert.equal(dir.residentBytes(), 65536 + 32768 + 16384);

  dir.clear();
  assert.equal(dir.residentCount(), 0);
  assert.equal(dir.residentBytes(), 0);
  assert.equal(dir.hasBlock(10), false);
});

test('computeMissingBlockRanges aligns to block size and coalesces contiguous holes', () => {
  const blockSize = 65536;
  const totalSize = 65536 * 6 + 1000;
  const cached = new Set([1, 3]);

  const spans = computeMissingBlockRanges(
    100,
    blockSize * 5 + 50,
    totalSize,
    blockSize,
    (id) => cached.has(id)
  );

  // Blocks touched: 0..5. Cached: 1, 3. Missing spans: [0..0], [2..2], [4..5]
  assert.deepEqual(spans, [
    { start: 0, end: 65536, startBlock: 0, endBlock: 0 },
    { start: 65536 * 2, end: 65536 * 3, startBlock: 2, endBlock: 2 },
    { start: 65536 * 4, end: 65536 * 6, startBlock: 4, endBlock: 5 },
  ]);
});

test('computePageSchedule loads strictly first 10 pages initially, then lazy loads on scroll and evicts far pages', () => {
  // Initial phase on a 120-page textbook: only pages 1..10
  const init = computePageSchedule({
    numPages: 120,
    anchorPage: 1,
    initialPhase: true,
    renderedPages: [],
  });
  assert.deepEqual(init.toLoad, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(init.toEvict, []);

  // Scroll phase at page 25 with pages 1..10 still rendered: loads around 25 and evicts farthest early pages
  const scrolled = computePageSchedule({
    numPages: 120,
    anchorPage: 25,
    initialPhase: false,
    lookbehindPages: 2,
    lookaheadPages: 5,
    maxResidentPages: 14,
    renderedPages: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  });

  // Should schedule pages 23..30 ordered closest to 25 first
  assert.equal(scrolled.toLoad[0], 25);
  assert.deepEqual(new Set(scrolled.toLoad), new Set([23, 24, 25, 26, 27, 28, 29, 30]));
  // 10 + 8 = 18 > maxResidentPages (14), so 4 farthest pages (1, 2, 3, 4) should be evicted
  assert.deepEqual(scrolled.toEvict, [1, 2, 3, 4]);
});
