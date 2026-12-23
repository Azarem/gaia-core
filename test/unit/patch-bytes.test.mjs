// `Label#offset` and `Label#offset/length`: replacing, inserting and deleting bytes inside a part.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembler, ChunkFile, DbRootUtils, RomProcessingConstants, RomProcessor, snes } from '../../dist/index.mjs';

const root = DbRootUtils.fromGameModule({
  config: {}, files: {}, blocks: {}, groups: {}, structs: {}, labels: {}, names: {}, rewrites: {}, transforms: {}, overrides: {},
  mnemonics: {}, strings: {}, types: {}, headers: snes.headers, addrModes: snes.addressingModes, copdef: {},
  fileTypes: { Block: { extension: 'asm', type: 'Block', isBlock: true }, Patch: { extension: 'patch.asm', type: 'Patch', isPatch: true } },
});
const assemble = (ext, name, textData) => {
  const file = new ChunkFile(root.fileExtLookup[ext], name);
  Object.assign(file, { textData });
  file.parts = new Assembler(root, file, []).parseAssembly().blocks;
  for (const p of file.parts) p.file = file;
  return file;
};
// offsets: PHA 0, LDA 1, STA 4, RTL 7
const apply = (...patches) => {
  const file = assemble('asm', 'code', 'Part {\n PHA\n LDA #$1234\n STA $0010, X\n RTL\n}\n');
  const part = file.parts.find(p => p.label === 'Part');
  assert.equal(part.size, 8);
  RomProcessor.applyPatches([file], patches.map((t, i) => assemble('patch.asm', `p${i}`, t)), { PART: part });
  assert.equal(part.size, part.objList.reduce((n, o) => n + RomProcessingConstants.getSize(o), 0));
  return part.objList.map(o => o.mnem + (o.operands.length ? ` ${o.operands[0].value.toString(16)}` : ''));
};

test('the label forms', () => {
  const of = l => { const { name, kind, offset, length } = RomProcessingConstants.parseOverride(l); return [name, kind, offset, length]; };
  assert.deepEqual(of('a.Part#1F'), ['Part', 'bytes', 0x1F, undefined]);
  assert.deepEqual(of('a.Part#1F/A'), ['Part', 'bytes', 0x1F, 10]);
  assert.deepEqual(of('Part.at(1F/0)'), ['Part', 'bytes', 0x1F, 0]);
  assert.deepEqual(of('Part#/2'), ['Part', 'bytes', 0, 2]);
  assert.equal(RomProcessingConstants.parseOverride('Part.after(1/2)'), null);
});

test('without a length the content sets the size, and a half covered instruction goes', () => {
  assert.deepEqual(apply('Part#1 { LDA #$5678 }'), ['PHA', 'LDA 5678', 'STA 10', 'RTL']);
  assert.deepEqual(apply('Part#1 { NOP }'), ['PHA', 'NOP', 'STA 10', 'RTL']);
});

test('a length replaces, inserts and deletes', () => {
  assert.deepEqual(apply('Part#1/3 { NOP }'), ['PHA', 'NOP', 'STA 10', 'RTL']);
  assert.deepEqual(apply('Part#1/6 { NOP }'), ['PHA', 'NOP', 'RTL']);
  assert.deepEqual(apply('Part#4/0 {\n NOP\n CLC\n}'), ['PHA', 'LDA 1234', 'NOP', 'CLC', 'STA 10', 'RTL']);
  assert.deepEqual(apply('Part#0/0 { NOP }'), ['NOP', 'PHA', 'LDA 1234', 'STA 10', 'RTL']);
  assert.deepEqual(apply('Part#8/0 { NOP }'), ['PHA', 'LDA 1234', 'STA 10', 'RTL', 'NOP']);
  assert.deepEqual(apply('Part#1/3 { }'), ['PHA', 'STA 10', 'RTL']);
  assert.deepEqual(apply('Part.at(1/3) { }'), ['PHA', 'STA 10', 'RTL']);
});

test('offsets are those of the original part, in any order of patches', () => {
  const insert = 'Part#1/0 {\n NOP\n}', change = 'Part#4 { STA $0020, X }', cut = 'Part#1/3 { }';
  const want = ['PHA', 'NOP', 'LDA 1234', 'STA 20', 'RTL'];
  assert.deepEqual(apply(insert, change), want);
  assert.deepEqual(apply(change, insert), want);
  assert.deepEqual(apply(cut, change), ['PHA', 'STA 20', 'RTL']);
  assert.deepEqual(apply('Part-= { CLC }', change), ['CLC', 'PHA', 'LDA 1234', 'STA 20', 'RTL']);
  assert.deepEqual(apply('Part#4 { STA $0030, X }', change), ['PHA', 'LDA 1234', 'STA 20', 'RTL']);
});

test('ranges that do not fit are refused', () => {
  assert.throws(() => apply('Part#2/2 { NOP }'), /between two instructions/);
  assert.throws(() => apply('Part#1/2 { NOP }'), /between two instructions/);
  assert.throws(() => apply('Part#2/0 { NOP }'), /between two instructions/);
  assert.throws(() => apply('Part#7/2 { NOP }'), /only 0x8 bytes/);
  assert.throws(() => apply('Part#1 { }'), /no content/);
  assert.throws(() => apply('Part#1/3 { }', 'Part#1 { LDA #$5678 }'), /overlaps bytes/);
});
