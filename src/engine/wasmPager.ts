export interface ByteRangeSpan {
  start: number;
  end: number; // exclusive
  startBlock: number;
  endBlock: number; // inclusive
}

export interface PageScheduleInput {
  numPages: number;
  anchorPage: number;
  initialPhase: boolean;
  initialPrefetchCount?: number;
  lookbehindPages?: number;
  lookaheadPages?: number;
  maxResidentPages?: number;
  renderedPages: Iterable<number>;
}

export interface PageScheduleResult {
  toLoad: number[];
  toEvict: number[];
}

export interface BlockDirectory {
  readonly isWasmBacked: boolean;
  readonly capacityBlocks: number;
  init(capacity: number): void;
  hasBlock(blockId: number): boolean;
  touchBlock(blockId: number, byteLen: number, tick: number): number;
  residentCount(): number;
  residentBytes(): number;
  clear(): void;
}

// --- Pure WebAssembly (MVP) Binary Encoder for Linear-Memory LRU Block Directory ---
// Memory layout (1 WASM page = 65536 bytes):
// Up to 2048 slots * 12 bytes = 24576 bytes:
//   [slot * 12 + 0] -> blockId (i32, -1 = empty)
//   [slot * 12 + 4] -> tick (i32)
//   [slot * 12 + 8] -> byteLen (i32)

function encodeU32Leb(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

function encodeS32Leb(value: number): number[] {
  const out: number[] = [];
  let v = value | 0;
  let more = true;
  while (more) {
    let byte = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
      more = false;
    } else {
      byte |= 0x80;
    }
    out.push(byte);
  }
  return out;
}

function encodeSection(id: number, payload: number[]): number[] {
  return [id, ...encodeU32Leb(payload.length), ...payload];
}

function encodeStr(str: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(str));
  return [...encodeU32Leb(bytes.length), ...bytes];
}

function encodeFuncBody(locals: Array<[number, number]>, instrs: number[]): number[] {
  const localBytes: number[] = [...encodeU32Leb(locals.length)];
  for (const [count, valType] of locals) {
    localBytes.push(...encodeU32Leb(count), valType);
  }
  const body = [...localBytes, ...instrs, 0x0b]; // end
  return [...encodeU32Leb(body.length), ...body];
}

const I32 = 0x7f;
const OP = {
  block: 0x02,
  loop: 0x03,
  voidType: 0x40,
  ifOp: 0x04,
  elseOp: 0x05,
  end: 0x0b,
  br: 0x0c,
  brIf: 0x0d,
  ret: 0x0f,
  call: 0x10,
  localGet: 0x20,
  localSet: 0x21,
  localTee: 0x22,
  globalGet: 0x23,
  globalSet: 0x24,
  i32Load: 0x28,
  i32Store: 0x36,
  i32Const: 0x41,
  i32Eqz: 0x45,
  i32Eq: 0x46,
  i32LtS: 0x48,
  i32GtS: 0x4a,
  i32GeS: 0x4e,
  i32Add: 0x6a,
  i32Sub: 0x6b,
  i32Mul: 0x6c,
} as const;

export function buildPagerWasmBytes(): Uint8Array {
  // Type section:
  // 0: (i32) -> ()          [init]
  // 1: (i32) -> (i32)       [hasBlock]
  // 2: (i32, i32, i32) -> (i32) [touchBlock]
  // 3: () -> (i32)          [residentCount, residentBytes]
  // 4: () -> ()             [clear]
  const typeSection = encodeSection(1, [
    5,
    0x60, 1, I32, 0,
    0x60, 1, I32, 1, I32,
    0x60, 3, I32, I32, I32, 1, I32,
    0x60, 0, 1, I32,
    0x60, 0, 0,
  ]);

  // Function section: 6 functions using type indices [0, 1, 2, 3, 3, 4]
  const funcSection = encodeSection(3, [6, 0, 1, 2, 3, 3, 4]);

  // Memory section: 1 memory, min 1 page (64 KB), max 2 pages
  const memSection = encodeSection(5, [1, 0x01, 1, 2]);

  // Global section:
  // 0: g_capacity (mut i32) = 512
  // 1: g_count (mut i32) = 0
  // 2: g_bytes (mut i32) = 0
  const globalSection = encodeSection(6, [
    3,
    I32, 1, OP.i32Const, ...encodeS32Leb(512), OP.end,
    I32, 1, OP.i32Const, 0, OP.end,
    I32, 1, OP.i32Const, 0, OP.end,
  ]);

  // Export section
  const exportSection = encodeSection(7, [
    7,
    ...encodeStr('memory'), 0x02, 0,
    ...encodeStr('init'), 0x00, 0,
    ...encodeStr('hasBlock'), 0x00, 1,
    ...encodeStr('touchBlock'), 0x00, 2,
    ...encodeStr('residentCount'), 0x00, 3,
    ...encodeStr('residentBytes'), 0x00, 4,
    ...encodeStr('clear'), 0x00, 5,
  ]);

  // Func 0: init(capacity: i32)
  // locals: i (local 1), addr (local 2)
  const fnInit = encodeFuncBody([[2, I32]], [
    // clamp capacity to [1, 2048]
    OP.localGet, 0,
    OP.i32Const, ...encodeS32Leb(1),
    OP.i32LtS,
    OP.ifOp, OP.voidType,
      OP.i32Const, ...encodeS32Leb(1),
      OP.localSet, 0,
    OP.end,
    OP.localGet, 0,
    OP.i32Const, ...encodeS32Leb(2048),
    OP.i32GtS,
    OP.ifOp, OP.voidType,
      OP.i32Const, ...encodeS32Leb(2048),
      OP.localSet, 0,
    OP.end,
    OP.localGet, 0,
    OP.globalSet, 0, // g_capacity
    OP.i32Const, 0,
    OP.globalSet, 1, // g_count = 0
    OP.i32Const, 0,
    OP.globalSet, 2, // g_bytes = 0
    OP.i32Const, 0,
    OP.localSet, 1, // i = 0
    OP.block, OP.voidType,
      OP.loop, OP.voidType,
        OP.localGet, 1,
        OP.globalGet, 0,
        OP.i32GeS,
        OP.brIf, 1,
        OP.localGet, 1,
        OP.i32Const, ...encodeS32Leb(12),
        OP.i32Mul,
        OP.localTee, 2,
        OP.i32Const, ...encodeS32Leb(-1),
        OP.i32Store, 2, 0, // blockId = -1
        OP.localGet, 2,
        OP.i32Const, 0,
        OP.i32Store, 2, 4, // tick = 0
        OP.localGet, 2,
        OP.i32Const, 0,
        OP.i32Store, 2, 8, // byteLen = 0
        OP.localGet, 1,
        OP.i32Const, 1,
        OP.i32Add,
        OP.localSet, 1,
        OP.br, 0,
      OP.end,
    OP.end,
  ]);

  // Func 1: hasBlock(blockId: i32) -> i32
  // locals: i (local 1)
  const fnHasBlock = encodeFuncBody([[1, I32]], [
    OP.i32Const, 0,
    OP.localSet, 1,
    OP.block, OP.voidType,
      OP.loop, OP.voidType,
        OP.localGet, 1,
        OP.globalGet, 0,
        OP.i32GeS,
        OP.brIf, 1,
        OP.localGet, 1,
        OP.i32Const, ...encodeS32Leb(12),
        OP.i32Mul,
        OP.i32Load, 2, 0,
        OP.localGet, 0,
        OP.i32Eq,
        OP.ifOp, OP.voidType,
          OP.i32Const, 1,
          OP.ret,
        OP.end,
        OP.localGet, 1,
        OP.i32Const, 1,
        OP.i32Add,
        OP.localSet, 1,
        OP.br, 0,
      OP.end,
    OP.end,
    OP.i32Const, 0,
  ]);

  // Func 2: touchBlock(blockId: i32, byteLen: i32, tick: i32) -> i32
  // params: 0=blockId, 1=byteLen, 2=tick
  // locals: 3=i, 4=addr, 5=curId, 6=emptyIdx, 7=lruIdx, 8=minTick, 9=curTick, 10=evictedId
  const fnTouchBlock = encodeFuncBody([[8, I32]], [
    OP.i32Const, ...encodeS32Leb(-1),
    OP.localSet, 6, // emptyIdx = -1
    OP.i32Const, 0,
    OP.localSet, 7, // lruIdx = 0
    OP.i32Const, ...encodeS32Leb(0x7fffffff),
    OP.localSet, 8, // minTick = INT_MAX
    OP.i32Const, 0,
    OP.localSet, 3, // i = 0
    OP.block, OP.voidType,
      OP.loop, OP.voidType,
        OP.localGet, 3,
        OP.globalGet, 0,
        OP.i32GeS,
        OP.brIf, 1,
        OP.localGet, 3,
        OP.i32Const, ...encodeS32Leb(12),
        OP.i32Mul,
        OP.localTee, 4,
        OP.i32Load, 2, 0,
        OP.localTee, 5,
        // if curId == blockId -> update in place & return -1
        OP.localGet, 0,
        OP.i32Eq,
        OP.ifOp, OP.voidType,
          OP.globalGet, 2,
          OP.localGet, 4,
          OP.i32Load, 2, 8, // old byteLen
          OP.i32Sub,
          OP.localGet, 1,
          OP.i32Add,
          OP.globalSet, 2,
          OP.localGet, 4,
          OP.localGet, 2,
          OP.i32Store, 2, 4, // tick
          OP.localGet, 4,
          OP.localGet, 1,
          OP.i32Store, 2, 8, // byteLen
          OP.i32Const, ...encodeS32Leb(-1),
          OP.ret,
        OP.end,
        // if curId == -1 and emptyIdx == -1 -> emptyIdx = i
        OP.localGet, 5,
        OP.i32Const, ...encodeS32Leb(-1),
        OP.i32Eq,
        OP.ifOp, OP.voidType,
          OP.localGet, 6,
          OP.i32Const, ...encodeS32Leb(-1),
          OP.i32Eq,
          OP.ifOp, OP.voidType,
            OP.localGet, 3,
            OP.localSet, 6,
          OP.end,
        OP.elseOp,
          // track minimum tick
          OP.localGet, 4,
          OP.i32Load, 2, 4,
          OP.localTee, 9,
          OP.localGet, 8,
          OP.i32LtS,
          OP.ifOp, OP.voidType,
            OP.localGet, 9,
            OP.localSet, 8,
            OP.localGet, 3,
            OP.localSet, 7,
          OP.end,
        OP.end,
        OP.localGet, 3,
        OP.i32Const, 1,
        OP.i32Add,
        OP.localSet, 3,
        OP.br, 0,
      OP.end,
    OP.end,
    // Not resident: check if emptyIdx != -1
    OP.localGet, 6,
    OP.i32Const, ...encodeS32Leb(-1),
    OP.i32Eq,
    OP.i32Eqz,
    OP.ifOp, OP.voidType,
      OP.localGet, 6,
      OP.i32Const, ...encodeS32Leb(12),
      OP.i32Mul,
      OP.localTee, 4,
      OP.localGet, 0,
      OP.i32Store, 2, 0,
      OP.localGet, 4,
      OP.localGet, 2,
      OP.i32Store, 2, 4,
      OP.localGet, 4,
      OP.localGet, 1,
      OP.i32Store, 2, 8,
      OP.globalGet, 1,
      OP.i32Const, 1,
      OP.i32Add,
      OP.globalSet, 1,
      OP.globalGet, 2,
      OP.localGet, 1,
      OP.i32Add,
      OP.globalSet, 2,
      OP.i32Const, ...encodeS32Leb(-1),
      OP.ret,
    OP.end,
    // Cache full: evict lruIdx
    OP.localGet, 7,
    OP.i32Const, ...encodeS32Leb(12),
    OP.i32Mul,
    OP.localTee, 4,
    OP.i32Load, 2, 0,
    OP.localSet, 10, // evictedId
    OP.globalGet, 2,
    OP.localGet, 4,
    OP.i32Load, 2, 8,
    OP.i32Sub,
    OP.localGet, 1,
    OP.i32Add,
    OP.globalSet, 2,
    OP.localGet, 4,
    OP.localGet, 0,
    OP.i32Store, 2, 0,
    OP.localGet, 4,
    OP.localGet, 2,
    OP.i32Store, 2, 4,
    OP.localGet, 4,
    OP.localGet, 1,
    OP.i32Store, 2, 8,
    OP.localGet, 10,
  ]);

  // Func 3: residentCount() -> i32
  const fnResidentCount = encodeFuncBody([], [OP.globalGet, 1]);

  // Func 4: residentBytes() -> i32
  const fnResidentBytes = encodeFuncBody([], [OP.globalGet, 2]);

  // Func 5: clear() -> ()
  const fnClear = encodeFuncBody([], [
    OP.globalGet, 0,
    OP.call, 0,
  ]);

  const codeSection = encodeSection(10, [
    6,
    ...fnInit,
    ...fnHasBlock,
    ...fnTouchBlock,
    ...fnResidentCount,
    ...fnResidentBytes,
    ...fnClear,
  ]);

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // magic \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    ...typeSection,
    ...funcSection,
    ...memSection,
    ...globalSection,
    ...exportSection,
    ...codeSection,
  ]);
}

interface PagerWasmExports {
  init(capacity: number): void;
  hasBlock(blockId: number): number;
  touchBlock(blockId: number, byteLen: number, tick: number): number;
  residentCount(): number;
  residentBytes(): number;
  clear(): void;
}

function createFallbackDirectory(capacityBlocks: number): BlockDirectory {
  const map = new Map<number, { tick: number; byteLen: number }>();
  let cap = Math.max(1, Math.min(2048, capacityBlocks));
  let totalBytes = 0;

  return {
    isWasmBacked: false,
    get capacityBlocks() {
      return cap;
    },
    init(capacity: number) {
      cap = Math.max(1, Math.min(2048, capacity));
      map.clear();
      totalBytes = 0;
    },
    hasBlock(blockId: number) {
      return map.has(blockId);
    },
    touchBlock(blockId: number, byteLen: number, tick: number) {
      const existing = map.get(blockId);
      if (existing) {
        totalBytes += byteLen - existing.byteLen;
        existing.tick = tick;
        existing.byteLen = byteLen;
        return -1;
      }
      if (map.size < cap) {
        map.set(blockId, { tick, byteLen });
        totalBytes += byteLen;
        return -1;
      }
      let lruId = -1;
      let minTick = Number.POSITIVE_INFINITY;
      for (const [id, entry] of map.entries()) {
        if (entry.tick < minTick) {
          minTick = entry.tick;
          lruId = id;
        }
      }
      if (lruId !== -1) {
        const old = map.get(lruId)!;
        totalBytes -= old.byteLen;
        map.delete(lruId);
      }
      map.set(blockId, { tick, byteLen });
      totalBytes += byteLen;
      return lruId;
    },
    residentCount() {
      return map.size;
    },
    residentBytes() {
      return totalBytes;
    },
    clear() {
      map.clear();
      totalBytes = 0;
    },
  };
}

let compiledModulePromise: Promise<WebAssembly.Module | null> | null = null;

async function getCompiledWasmModule(): Promise<WebAssembly.Module | null> {
  if (typeof WebAssembly === 'undefined') return null;
  if (!compiledModulePromise) {
    compiledModulePromise = Promise.resolve().then(() => {
      const bytes = buildPagerWasmBytes();
      return WebAssembly.compile(bytes as unknown as BufferSource);
    }).catch(() => null);
  }
  return compiledModulePromise;
}

export async function createWasmBlockDirectory(capacityBlocks = 384): Promise<BlockDirectory> {
  const mod = await getCompiledWasmModule();
  if (!mod) {
    return createFallbackDirectory(capacityBlocks);
  }
  const instance = await WebAssembly.instantiate(mod);
  const exports = instance.exports as unknown as PagerWasmExports;
  exports.init(capacityBlocks);

  return {
    isWasmBacked: true,
    capacityBlocks,
    init(capacity: number) {
      exports.init(capacity);
    },
    hasBlock(blockId: number) {
      return exports.hasBlock(blockId) === 1;
    },
    touchBlock(blockId: number, byteLen: number, tick: number) {
      return exports.touchBlock(blockId, byteLen, tick);
    },
    residentCount() {
      return exports.residentCount();
    },
    residentBytes() {
      return exports.residentBytes();
    },
    clear() {
      exports.clear();
    },
  };
}

/**
 * Aligns a requested [begin, end) byte range to fixed-size blocks (e.g. 64 KB),
 * skips any blocks already cached in the WASM block directory, and coalesces
 * contiguous missing blocks into optimal HTTP 206 byte-range spans.
 */
export function computeMissingBlockRanges(
  begin: number,
  end: number,
  totalSize: number,
  blockSize: number,
  hasBlock: (blockId: number) => boolean
): ByteRangeSpan[] {
  if (totalSize <= 0 || begin >= end || begin >= totalSize) return [];
  const clampedBegin = Math.max(0, begin);
  const clampedEnd = Math.min(totalSize, end);
  if (clampedBegin >= clampedEnd) return [];

  const firstBlock = Math.floor(clampedBegin / blockSize);
  const lastBlock = Math.floor((clampedEnd - 1) / blockSize);

  const spans: ByteRangeSpan[] = [];
  let spanStartBlock = -1;

  for (let b = firstBlock; b <= lastBlock; b++) {
    const cached = hasBlock(b);
    if (!cached && spanStartBlock === -1) {
      spanStartBlock = b;
    } else if (cached && spanStartBlock !== -1) {
      const prevEndBlock = b - 1;
      spans.push({
        start: spanStartBlock * blockSize,
        end: Math.min(totalSize, (prevEndBlock + 1) * blockSize),
        startBlock: spanStartBlock,
        endBlock: prevEndBlock,
      });
      spanStartBlock = -1;
    }
  }

  if (spanStartBlock !== -1) {
    spans.push({
      start: spanStartBlock * blockSize,
      end: Math.min(totalSize, (lastBlock + 1) * blockSize),
      startBlock: spanStartBlock,
      endBlock: lastBlock,
    });
  }

  return spans;
}

/**
 * Computes which pages to render right now and which offscreen pages to evict.
 * - Initial phase: strictly loads first 10 pages (1..min(10, numPages)) on the fly.
 * - Scroll phase: lazy-loads [anchor - lookbehind .. anchor + lookahead] ordered by
 *   proximity to anchorPage, and evicts canvases outside maxResidentPages budget.
 */
export function computePageSchedule({
  numPages,
  anchorPage,
  initialPhase,
  initialPrefetchCount = 10,
  lookbehindPages = 2,
  lookaheadPages = 5,
  maxResidentPages = 14,
  renderedPages,
}: PageScheduleInput): PageScheduleResult {
  if (numPages <= 0) {
    return { toLoad: [], toEvict: [] };
  }

  const clampedAnchor = Math.max(1, Math.min(numPages, anchorPage));
  const renderedSet = new Set(renderedPages);
  const activeSet = new Set<number>();
  const toLoad: number[] = [];

  if (initialPhase) {
    const limit = Math.min(numPages, initialPrefetchCount);
    for (let p = 1; p <= limit; p++) {
      activeSet.add(p);
      if (!renderedSet.has(p)) {
        toLoad.push(p);
      }
    }
  } else {
    const minP = Math.max(1, clampedAnchor - lookbehindPages);
    const maxP = Math.min(numPages, clampedAnchor + lookaheadPages);

    // Order by distance from visible anchor (forward bias on tie)
    const candidates: number[] = [];
    for (let p = minP; p <= maxP; p++) {
      candidates.push(p);
      activeSet.add(p);
    }
    candidates.sort((a, b) => {
      const da = Math.abs(a - clampedAnchor);
      const db = Math.abs(b - clampedAnchor);
      if (da !== db) return da - db;
      return a - b;
    });

    for (const p of candidates) {
      if (!renderedSet.has(p)) {
        toLoad.push(p);
      }
    }
  }

  const toEvict: number[] = [];
  const totalAfter = renderedSet.size + toLoad.length;
  if (totalAfter > maxResidentPages) {
    const candidatesToEvict = Array.from(renderedSet)
      .filter((p) => !activeSet.has(p))
      .sort((a, b) => Math.abs(b - clampedAnchor) - Math.abs(a - clampedAnchor));

    let excess = totalAfter - maxResidentPages;
    for (const p of candidatesToEvict) {
      if (excess <= 0) break;
      toEvict.push(p);
      excess--;
    }
  }

  return { toLoad, toEvict };
}
