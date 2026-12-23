// WordRLE, PlaneRLE and the choice of the algorithm per file.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkFile, DbFile, DbFileType, QuintetLZ, WordRLE, PlaneRLE, resolveCompression, RomProcessor } from '../../dist/index.mjs';

const words = (...w) => new Uint8Array(w.flatMap((x) => [x & 0xFF, x >> 8]));

test('WordRLE expands value and extra repeats', () => {
  assert.deepEqual(new WordRLE().expand(words(0x0005, 0x0401, 0x01FF)), words(5, 1, 1, 1, 0x1FF));
});

test('WordRLE takes the longest run, 128 cells at most', () => {
  const cells = words(...Array(300).fill(7), 8);
  const packed = new WordRLE().compact(cells);
  assert.deepEqual(packed, words(0xFE07, 0xFE07, (43 << 9) | 7, 8));
  assert.deepEqual(new WordRLE().expand(packed), cells);
});

test('WordRLE keeps to the given range of a ROM', () => {
  assert.deepEqual(new WordRLE().expand(words(0xFFFF, 0x0203, 0xFFFF), 2, 2), words(3, 3));
});

test('WordRLE refuses what it cannot store', () => {
  assert.throws(() => new WordRLE().compact(words(0x200)), /over 511/);
  assert.throws(() => new WordRLE().compact(new Uint8Array(3)), /odd length/);
});

test('algorithm: by name, else the default; unknown names fail', () => {
  const lz = new QuintetLZ();
  assert.equal(resolveCompression(undefined, lz), lz);
  assert.equal(resolveCompression(undefined), undefined);
  assert.ok(resolveCompression('WordRLE', lz) instanceof WordRLE);
  assert.throws(() => resolveCompression('Nope'), /Unknown compression: Nope/);
});

test('a file type names its algorithm, a file can name another', () => {
  const rom = words(0x0203);
  const type = new DbFileType({ name: 'Map', extension: 'map', type: 'Binary', compressed: true, compression: 'WordRLE' });
  const file = (extra) => new DbFile({ name: 'a', type: 'Map', start: 0, end: 2, ...extra });
  const chunk = new ChunkFile(type, 'a');
  chunk.enrichWithRawDataFromDbFile(file({}), rom, undefined);
  assert.deepEqual(chunk.rawData, words(3, 3));
  assert.throws(() => new ChunkFile(type, 'a').enrichWithRawDataFromDbFile(file({ compression: 'Nope' }), rom, undefined), /Unknown compression/);
});

test('PlaneRLE expands the five sections of a map', () => {
  // every cell: high byte bit 7 and bits 2-4 = 5, low byte 0x21
  const packed = [
    0xFF, 0xFF, 72,          // plane 7: 72 bytes of FF
    0x00, 0x00, 72,          // plane 6: zeros
    0xD2, 0x40,              // nibbles: 1 101 = 5 repeated, count 0x240 (576)
  ];
  const map = new Uint8Array(1152);
  for (let i = 0; i < 576; i++) { map[i * 2] = 0x21; map[i * 2 + 1] = 0x80 | (5 << 2); }
  const codec = new PlaneRLE();
  const out = codec.compact(map);
  assert.deepEqual([...out.slice(0, 8)], packed);
  assert.deepEqual(codec.expand(out), map);
  assert.equal(out[out.length - 1], 0);
});

test('PlaneRLE takes nibble runs of 4 or more and refuses what it cannot store', () => {
  const map = new Uint8Array(1152);
  for (let i = 0; i < 3; i++) map[i * 2 + 1] = 1 << 2;   // a run of 3: three single nibbles
  const codec = new PlaneRLE();
  const out = codec.compact(map);
  assert.deepEqual(codec.expand(out), map);
  assert.ok(out.includes(0x11));                         // 0001 0001: two single cells of 1
  map[1] = 0x02;
  assert.throws(() => codec.compact(map), /bit 1 or 5/);
  assert.throws(() => codec.compact(new Uint8Array(10)), /1152 bytes/);
  assert.throws(() => codec.expand(new Uint8Array([0xFF])), /ends early/);
});

test('keepPacked: packed bytes are reused only while they expand to the unpacked data', () => {
  const lz = new QuintetLZ();
  const data = new Uint8Array([0x12, 0x34, ...Array.from({ length: 64 }, (_, i) => i & 7)]);
  const packed = new Uint8Array([0x12, 0x34, ...lz.compact(data, 2)]);
  assert.equal(RomProcessor.packedMatches(packed, data, 2, lz), true);
  const edited = data.slice(); edited[10] ^= 1;
  assert.equal(RomProcessor.packedMatches(packed, edited, 2, lz), false);
  const header = data.slice(); header[0] ^= 1;
  assert.equal(RomProcessor.packedMatches(packed, header, 2, lz), false);
});
