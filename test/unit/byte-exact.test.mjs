// The copy of the mapping that the byte-exact test uses.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { byteExactModule, testByteExact } from '../../dist/index.mjs';

const source = () => ({
  config: { keepPacked: true }, transforms: { a: [] }, rewrites: { 1: 2, 3: 4 }, fileTypes: {}, structs: {},
  names: { 0x130: 'after' }, labels: { 1: 'name', 2: '#$8000' },
  strings: { Text: { terminator: 0xCA, greedyTerminator: true, commands: {}, dictionaries: { d: { command: 0xD6, commandName: 'LU', entries: ['a'] } }, layers: [{ map: ['x', null, 'x'] }] } },
  files: { g: { s: { packed: { start: 0, end: 4, type: 'Bitmap' }, header: { start: 4, end: 8, type: 'Bitmap', compressed: false } } } },
  blocks: { g: {
    table: { start: 0x100, end: 0x140, type: '&thing', postProcess: 'Extract(1)', movable: true },
    owner: { start: 0x200, end: 0x220, type: 'Code' },
    sharer: { parts: { own: { start: 0x220, end: 0x230, type: 'Code' }, shared: { start: 0x210, end: 0x212, type: 'Code' } } },
    copy: { start: 0x204, end: 0x208, type: 'Code' },
  } },
});

test('the mapping it is given stays as it is', () => {
  const module = source();
  byteExactModule(module, { rawRanges: { table: [[0x120, 0x130]] }, config: { keepPacked: undefined }, dropRewrites: [3] });
  assert.deepEqual(module, source());
});

test('text keeps dictionary commands, terminators and glyph codes', () => {
  const { Text } = byteExactModule(source()).strings;
  assert.equal(Text.dictionaries, undefined);
  assert.equal(Text.greedyTerminator, undefined);
  assert.deepEqual(Text.commands, { LU: { id: 0xD6, types: ['Byte'] }, EOS: { id: 0xCA, types: [], halt: true } });
  assert.deepEqual(Text.layers[0].map, ['x', null, '\uE000']);
});

test('changes to code and values are left out', () => {
  const module = byteExactModule(source(), { config: { keepPacked: undefined }, dropRewrites: [3] });
  assert.deepEqual([module.transforms, module.rewrites, module.labels], [{}, { 1: 2 }, { 1: 'name' }]);
  assert.equal(module.config.keepPacked, undefined);
  const { packed, header } = module.files.g.s;
  assert.equal(packed.type, 'Bitmap');
  assert.ok(!('compressed' in header) && module.fileTypes[header.type]);
});

test('shared bytes belong to the first block, and raw ranges split a block', () => {
  const { g } = byteExactModule(source(), { rawRanges: { table: [[0x120, 0x130]] } }).blocks;
  assert.deepEqual(Object.keys(g), ['table', 'owner', 'sharer']);
  assert.deepEqual(Object.keys(g.sharer.parts), ['own']);
  assert.deepEqual(g.table, { movable: true, parts: {
    table: { start: 0x100, end: 0x120, type: '&thing' },
    table_000120: { start: 0x120, end: 0x130, type: 'Byte' },
    after: { start: 0x130, end: 0x140, type: 'thing' },
  } });
  assert.throws(() => byteExactModule(source(), { rawRanges: { sharer: [[0x220, 0x222]] } }), /one part/);
});

test('a missing ROM names the variable to set', async () => {
  await assert.rejects(testByteExact(source(), { romPath: undefined, romVariable: 'ROM_PATH_JP' }), /set ROM_PATH_JP/);
});
