// Split files, and file packages with recalculated offset tables.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsmBlock, ChunkFile, DbFile, DbFileType, RomLayout, RomProcessor, RomWriter, dataRanges, groupPackages, splitSize, updateOffsetTables } from '../../dist/index.mjs';

const type = new DbFileType({ name: 'Bin', extension: 'bin', type: 'Binary' });
const config = { memoryMode: 'Hi', cpuMode: 'Fast', pinnedLayout: true, sfxPack: 'Individual', entryPoints: [] };
const root = { config, headers: [], fileTypes: { Bin: type } };

/** A file as the rebuild sees it: the data of a files.json entry, or other data in its place. */
function load(entry, rom, data) {
  const db = new DbFile({ type: 'Bin', ...entry });
  const f = new ChunkFile(type, db.name);
  f.enrichWithRawDataFromDbFile(db, rom, undefined);
  Object.assign(f, { originalLocation: db.start, originalSize: db.size, crossPage: db.crossPage, split: db.split, package: db.package, offsetTable: db.offsetTable });
  if (data) { f.rawData = data; f.size = data.length; }
  return f;
}

async function build(files) {
  const pages = new RomLayout(files, root).organize();
  updateOffsetTables(groupPackages(files));
  const writer = new RomWriter(root);
  writer.allocate(pages);
  for (const f of files) await writer.writeFile(f, {});
  return writer.outBuffer;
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

// Package at $4:FFC0: a table (count word, 3 entries: offset, 0, size), then a, b (split) and c; other data around it
function sample() {
  const rom = new Uint8Array(0x60000).fill(0xEE);
  const put = (at, bytes) => rom.set(bytes, at);
  const be = (offset, size) => [0, 0, offset >> 8, offset & 0xFF, 0, 0, size >> 8, size & 0xFF];
  put(0x4FFC0, [0, 3, ...be(26, 10), ...be(36, 60), ...be(96, 8)]);
  put(0x4FFDA, Array(10).fill(0xA1));
  put(0x4FFE4, Array(28).fill(0xB1)); put(0x58000, Array(32).fill(0xB2));
  put(0x58020, Array(8).fill(0xC1));
  const entries = [
    { name: 'table', start: 0x4FFC0, end: 0x4FFDA, package: 'p', offsetTable: { start: 2, count: 3, stride: 8, size: 6, bigEndian: true } },
    { name: 'a', start: 0x4FFDA, end: 0x4FFE4, package: 'p', split: true },
    { name: 'b', start: 0x4FFE4, end: 0x58020, package: 'p', split: true },
    { name: 'c', start: 0x58020, end: 0x58028, package: 'p', split: true },
    { name: 'between', start: 0x50000, end: 0x50040 },
    { name: 'after', start: 0x58028, end: 0x58040 },
  ];
  return { rom, entries };
}
/** Follows the table the way a loader does. */
function read(rom, i) {
  const base = 0x4FFC0, at = base + 2 + i * 8, size = (rom[at + 6] << 8) | rom[at + 7];
  const l = (base & 0x7FFF) + ((rom[at + 2] << 8) | rom[at + 3]);
  const start = (((base >> 16) + (l >> 15)) << 16) | 0x8000 | (l & 0x7FFF);
  return [start, dataRanges(start, size, true).flatMap(([a, b]) => [...rom.subarray(a, b)])];
}

test('unchanged files rebuild to the same bytes', async () => {
  const { rom, entries } = sample();
  const files = entries.map((e) => load(e, rom));
  assert.deepEqual(files[2].rawData, new Uint8Array([...Array(28).fill(0xB1), ...Array(32).fill(0xB2)]));
  const out = await build(files);
  for (const [a, b] of [[0x4FFC0, 0x50040], [0x58000, 0x58040]]) assert.deepEqual(out.subarray(a, b), rom.subarray(a, b));
});

test('a longer file moves the ones after it, and what stood behind the package', async () => {
  const { rom, entries } = sample();
  const longer = new Uint8Array(41).fill(0xAA);
  const files = entries.map((e) => load(e, rom, e.name === 'a' ? longer : undefined));
  const out = await build(files);
  assert.deepEqual(read(out, 0), [0x4FFDA, [...longer]]);
  assert.deepEqual(read(out, 1), [0x58004, [...files[2].rawData]]);
  assert.deepEqual(read(out, 2), [0x58040, Array(8).fill(0xC1)]);
  assert.equal(files[4].location, 0x50000);
  assert.notEqual(files[5].location, 0x58028);
  assert.deepEqual([...out.subarray(files[5].location, files[5].location + 24)], Array(24).fill(0xEE));
});

test('a shorter file pulls the ones after it up', async () => {
  const { rom, entries } = sample();
  const files = entries.map((e) => load(e, rom, e.name === 'b' ? new Uint8Array(4).fill(0xBB) : undefined));
  const out = await build(files);
  assert.deepEqual(read(out, 1), [0x4FFE4, Array(4).fill(0xBB)]);
  assert.deepEqual(read(out, 2), [0x4FFE8, Array(8).fill(0xC1)]);
  assert.equal(files[5].location, 0x58028);
});

test('a file that is not split goes to the next bank as a whole', async () => {
  const { rom, entries } = sample();
  entries[3] = { ...entries[3], split: undefined };
  const files = entries.map((e) => load(e, rom, e.name === 'b' ? new Uint8Array(24).fill(0xBB) : undefined));
  const out = await build(files);
  assert.deepEqual(read(out, 2), [0x58000, Array(8).fill(0xC1)]);
});

test('without pinnedLayout each file of a package is placed on its own, and the table follows it', async () => {
  const { rom, entries } = sample();
  const files = entries.map((e) => load(e, rom));
  const free = { ...root, config: { ...config, pinnedLayout: false } };
  const pages = new RomLayout(files, free).organize();
  updateOffsetTables(groupPackages(files));
  const writer = new RomWriter(free);
  writer.allocate(pages);
  for (const f of files) await writer.writeFile(f, {});
  const out = writer.outBuffer;
  const [table, a, b, c] = files;
  // b ran over the end of a page; it fits in one, so it is packed like the others: anywhere in the upper half of a bank
  for (const f of [table, a, b, c]) assert.ok(f.location & 0x8000, `${f.name} at ${f.location.toString(16)}`);
  assert.equal(dataRanges(b.location, b.size, b.split).length, 1);
  // follow each entry from the table's place, as the loader does (offsets count the upper halves; they may be negative)
  const half = (x) => (x >> 16) * 0x8000 + (x & 0x7FFF), address = (h) => ((h >> 15) << 16) | 0x8000 | (h & 0x7FFF);
  for (const [i, f] of [a, b, c].entries()) {
    const at = table.location + 2 + i * 8;
    const offset = new DataView(out.buffer, out.byteOffset).getInt32(at, false);
    const start = address(half(table.location) + offset);
    assert.equal(start, f.location, f.name);
    assert.deepEqual(dataRanges(start, f.size, f.split).flatMap(([x, y]) => [...out.subarray(x, y)]), [...f.rawData], f.name);
  }
});

test('without pinnedLayout a crossPage file is packed like any other, and one larger than a page stays inside one bank', () => {
  const rom = new Uint8Array(0x40000).fill(0xEE);
  const free = { ...root, config: { ...config, pinnedLayout: false } };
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

test('errors', async () => {
  const { rom, entries } = sample();
  assert.throws(() => new DbFile({ name: 'x', type: 'Bin', start: 0, end: 4, offsetTable: { count: 1, stride: 4 } }), /needs a package/);
  await assert.rejects(build(entries.filter((e) => e.name !== 'c').map((e) => load(e, rom))), /entry 2 points at no file/);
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
