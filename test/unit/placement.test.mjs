// Placement rules of the free and pinned layouts: split files, chains, upper, crossPage files, runs of blocks.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsmBlock, ChunkFile, DbFile, DbFileType, RomLayout, RomProcessor, dataRanges, splitSize } from '../../dist/index.mjs';

const type = new DbFileType({ name: 'Bin', extension: 'bin', type: 'Binary' });
const config = { memoryMode: 'Hi', cpuMode: 'Fast', pinnedLayout: true, entryPoints: [] };
const root = { config, headers: [], fileTypes: { Bin: type } };

/** A file as the rebuild sees it: the data of a files.json entry, or other data in its place. */
function load(entry, rom, data) {
  const db = new DbFile({ type: 'Bin', ...entry });
  const f = new ChunkFile(type, db.name);
  f.enrichWithRawDataFromDbFile(db, rom, undefined);
  Object.assign(f, { originalLocation: db.start, originalSize: db.size, crossPage: db.crossPage, split: db.split, chain: db.chain, upper: db.upper });
  if (data) { f.rawData = data; f.size = data.length; }
  return f;
}

test('a split range counts one half of each bank', () => {
  assert.equal(splitSize(0x4FFF0, 0x58010), 0x20);
  assert.deepEqual(dataRanges(0x4FFF0, 0x8020, true), [[0x4FFF0, 0x50000], [0x58000, 0x60000], [0x68000, 0x68010]]);
  assert.deepEqual(dataRanges(0x47FF0, 0x20, true), [[0x47FF0, 0x48000], [0x50000, 0x50010]]);
  assert.throws(() => splitSize(0x4FFF0, 0x57000), /same half/);
});

test('a split file covers only its own half', () => {
  const f = new DbFile({ name: 'a', type: 'Bin', start: 0x4FFF0, end: 0x58010, split: true });
  assert.deepEqual([0x4FFF0, 0x50000, 0x58000, 0x58010].map((x) => f.contains(x)), [true, false, true, false]);
});

// Records a loader walks one after another: a chain in the lower halves of banks 1 and 2, and two other files
function chained(memoryMode = 'Hi', pinnedLayout = false) {
  const rom = new Uint8Array(0x40000).fill(0xEE);
  const entries = [
    { name: 'r0', start: 0x10000, end: 0x16000, chain: 'sfx', upper: false },
    { name: 'r1', start: 0x16000, end: 0x21000, chain: 'sfx', upper: false, split: true },
    { name: 'r2', start: 0x21000, end: 0x21100, chain: 'sfx', upper: false },
    { name: 'x', start: 0x30000, end: 0x31000 },
    { name: 'y', start: 0x31000, end: 0x34000 },
  ];
  const files = entries.map((e) => load(e, rom));
  const layoutRoot = { ...root, config: { ...config, memoryMode, pinnedLayout }, files: entries.map((e) => new DbFile({ type: 'Bin', ...e })) };
  new RomLayout(files, layoutRoot).organize();
  return files;
}

test('a chain is laid back to back from the start of its page and keeps to its half', () => {
  const [r0, r1, r2, x, y] = chained();
  assert.deepEqual([r0.location, r1.location, r2.location], [0x10000, 0x16000, 0x21000]);
  assert.equal(r1.split, true);
  assert.deepEqual(dataRanges(r1.location, r1.size, true), [[0x16000, 0x18000], [0x20000, 0x21000]]);
  for (const f of [x, y]) for (const [s, e] of [[0x10000, 0x18000], [0x20000, 0x21100]]) assert.ok(f.location >= e || f.location + f.size <= s, f.name);
});

test('a file that files.json does not list joins the chain of its folder, at the end', () => {
  const rom = new Uint8Array(0x40000).fill(0xEE);
  const entries = [
    { name: 'r0', start: 0x10000, end: 0x10100, chain: 'sfx', group: 'sfx', upper: false },
    { name: 'r1', start: 0x10100, end: 0x10200, chain: 'sfx', group: 'sfx', upper: false },
  ];
  const files = entries.map((e) => Object.assign(load(e, rom), { folder: 'C:/game/extracted/sfx' }));
  const added = (name, folder) => Object.assign(new ChunkFile(type, name), { rawData: new Uint8Array(0x40), size: 0x40, folder });
  const [r3, r2, other] = [added('r3', 'C:/game/mod/sfx'), added('r2', 'C:/game/extracted/sfx'), added('x', 'C:/game/extracted/misc')];
  files.unshift(r3, other, r2);
  const layout = new RomLayout(files, { ...root, config: { ...config, pinnedLayout: false }, files: entries.map((e) => new DbFile({ type: 'Bin', ...e })) });
  layout.organize();
  assert.deepEqual(layout.chains.get('sfx').map((f) => f.name), ['r0', 'r1', 'r2', 'r3']);
  assert.deepEqual([r2.location, r3.location], [0x10200, 0x10240]);
  assert.equal(other.chain, undefined);
});

test('a pinned chain stays where it was', () => {
  const [r0, r1, r2] = chained('Hi', true);
  assert.deepEqual([r0.location, r1.location, r2.location], [0x10000, 0x16000, 0x21000]);
});

test('in LoROM a chain runs straight on into the next bank', () => {
  const rom = new Uint8Array(0x20000).fill(0xEE);
  const entries = [{ name: 'a', start: 0x8000, end: 0xFF00, chain: 'c' }, { name: 'b', start: 0xFF00, end: 0x10100, chain: 'c' }];
  const files = entries.map((e) => load(e, rom));
  new RomLayout(files, { ...root, config: { ...config, memoryMode: 'Lo', pinnedLayout: false }, files: entries.map((e) => new DbFile({ type: 'Bin', ...e })) }).organize();
  assert.deepEqual(files.map((f) => [f.location, f.split]), [[0x8000, undefined], [0xFF00, undefined]]);
});

test('without pinnedLayout a file with upper set goes only into that half of a bank', () => {
  const rom = new Uint8Array(0x40000).fill(0xEE);
  const entries = [{ name: 'low', start: 0x18000, end: 0x18100, upper: false }, { name: 'high', start: 0x10000, end: 0x10100, upper: true }, { name: 'any', start: 0x20000, end: 0x20100 }];
  const files = entries.map((e) => load(e, rom));
  new RomLayout(files, { ...root, config: { ...config, pinnedLayout: false }, files: [] }).organize();
  assert.equal(files[0].location & 0x8000, 0);
  assert.equal(files[1].location & 0x8000, 0x8000);
});

test('without pinnedLayout a crossPage file is packed like any other, and one larger than a page stays inside one bank', () => {
  const rom = new Uint8Array(0x40000).fill(0xEE);
  const free = { ...root, config: { ...config, pinnedLayout: false }, files: [] };
  const entries = [
    { name: 'small', start: 0x17000, end: 0x19000, crossPage: true },
    { name: 'large', start: 0x2C000, end: 0x3A000, crossPage: true },
    { name: 'other', start: 0x20000, end: 0x24000 },
  ];
  const files = entries.map((e) => load(e, rom));
  new RomLayout(files, free).organize();
  const [small, large] = files;
  assert.equal(small.location >> 15, (small.location + small.size - 1) >> 15, 'small fits in one page');
  assert.equal(large.location >> 16, (large.location + large.size - 1) >> 16, 'large stays in one bank');
  for (const a of files) for (const b of files) if (a !== b) assert.ok(a.location + a.size <= b.location || b.location + b.size <= a.location, a.name + ' overlaps ' + b.name);
});

test('pinned layout: a block from several places in the ROM is placed run by run', () => {
  const blockType = new DbFileType({ name: 'Assembly', extension: 'asm', type: 'Assembly', isBlock: true });
  const file = new ChunkFile(blockType, 'blk');
  const part = (label, size) => { const p = new AsmBlock(file, 0, size, label); return p; };
  file.parts = [part('A', 4), part('B', 2), part('C', 6)];
  file.originalRuns = [{ start: 0x8000, end: 0x8006, label: 'A' }, { start: 0x9000, end: 0x9006, label: 'C' }];
  const all = [file], asm = [file];
  RomProcessor.splitRuns(all, asm, true);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map(f => [f.name, f.originalLocation, f.originalSize, f.size]), [['blk', 0x8000, 6, 6], ['blk@009000', 0x9000, 6, 6]]);
  assert.equal(all[1].parts[0].file, all[1]);
  assert.equal(asm.length, 2);

  // a run whose first label is gone: the block stays whole
  const whole = new ChunkFile(blockType, 'whole');
  whole.parts = [new AsmBlock(whole, 0, 4, 'A'), new AsmBlock(whole, 0, 6, 'X')];
  whole.originalRuns = [{ start: 0x8000, end: 0x8004, label: 'A' }, { start: 0x9000, end: 0x9006, label: 'C' }];
  const all2 = [whole];
  RomProcessor.splitRuns(all2, [whole], true);
  assert.equal(all2.length, 1);
  assert.equal(whole.parts.length, 2);
});
