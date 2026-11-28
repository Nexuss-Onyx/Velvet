import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePageSelection } from './pageRangeParser';
import { buildZipArchive, crc32 } from './zipArchive';

test('parsePageSelection parses ranges, picked, and mixed page selections', () => {
  assert.deepEqual(parsePageSelection('1-5', 100), {
    ok: true,
    pages: [1, 2, 3, 4, 5],
  });

  assert.deepEqual(parsePageSelection('1,2,5,9', 100), {
    ok: true,
    pages: [1, 2, 5, 9],
  });

  assert.deepEqual(parsePageSelection('11, 17, 29-32, 70, 17', 100), {
    ok: true,
    pages: [11, 17, 29, 30, 31, 32, 70],
  });
});

test('parsePageSelection rejects invalid syntax and out-of-range values', () => {
  assert.equal(parsePageSelection('', 100).ok, false);
  assert.equal(parsePageSelection('0-5', 100).ok, false);
  assert.equal(parsePageSelection('10-5', 100).ok, false);
  assert.equal(parsePageSelection('1, 105', 100).ok, false);
  assert.equal(parsePageSelection('1,,2', 100).ok, false);
  assert.equal(parsePageSelection('1-a', 100).ok, false);
  assert.equal(parsePageSelection('1,', 100).ok, false);
});

test('buildZipArchive produces valid PKZIP headers and CRC-32', () => {
  const payload1 = new TextEncoder().encode('hello-jpg-1');
  const payload2 = new TextEncoder().encode('hello-jpg-2');
  const zip = buildZipArchive([
    { name: 'page-001.jpg', data: payload1 },
    { name: 'page-002.jpg', data: payload2 },
  ]);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // Local file header signature PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // CRC-32 matches expected standard value
  assert.equal(view.getUint32(14, true), crc32(payload1));
  // EOCD signature PK\x05\x06 at end - 22
  const eocdOffset = zip.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
});
