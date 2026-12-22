// WordRLE and the choice of the algorithm per file.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkFile, DbFile, DbFileType, QuintetLZ, WordRLE, resolveCompression } from '../../dist/index.mjs';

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
