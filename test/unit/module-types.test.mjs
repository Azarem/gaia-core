// Struct member types supplied by the baserom module (`memberTypes`): `!label` and plain numbers they write themselves,
// and lists counted by an earlier member (`entry[@0]`, `Byte[@2]`).
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkFile, DbRootUtils, RomWriter, snes } from '../../dist/index.mjs';

const big = (value) => [(value >> 8) & 0xFF, value & 0xFF];
const memberTypes = {
  /** a 16-bit number, high byte first */
  Big: { size: 2, read: (rom, p) => (rom[p] << 8) | rom[p + 1], write: () => { throw new Error('a number'); }, encode: big },
  /** distance of the target from the start of the part that holds the value */
  Offset: { size: 2, read: (rom, p, { part }) => ({ target: part.location + ((rom[p] << 8) | rom[p + 1]) }), write: (target, p, { part }) => big(target.location - part.location) },
  /** size of the file the label names */
  Size: { size: 2, read: () => 0, write: (target) => big(target.size) },
};
const structs = {
  table: { name: 'table', types: ['Big', 'entry[@0]', 'Byte', 'Byte[@2]'] },
  entry: { name: 'entry', types: ['Offset', 'Size'] },
};

async function build(text, pinnedLayout = false) {
  const root = DbRootUtils.fromGameModule({
    config: { memoryMode: 'Hi', cpuMode: 'Fast', compression: '', pinnedLayout }, memberTypes, structs,
    files: {}, blocks: {}, groups: {}, labels: {}, names: {}, rewrites: {}, transforms: {}, overrides: {},
    mnemonics: {}, strings: {}, types: {}, headers: [], addrModes: snes.addressingModes, copdef: {},
    fileTypes: { Block: { extension: 'asm', type: 'Block', isBlock: true }, Bin: { extension: 'bin', type: 'Binary' } },
  });
  const binary = (name, bytes) => Object.assign(new ChunkFile(root.fileExtLookup.bin, name), { rawData: Uint8Array.from(bytes), size: bytes.length });
  const files = [Object.assign(new ChunkFile(root.fileExtLookup.asm, 'tables'), { textData: text }), binary('first', [1, 2, 3]), binary('second', [4, 5, 6, 7, 8])];
  const { romData } = await new RomWriter(root).repack(files);
  const [tables, first, second] = files;
  return { at: tables.location, bytes: [...romData.subarray(tables.location, tables.location + tables.size)], first: first.location, second: second.location };
}

const TABLE = 'table [\n  table < #$0002, [\n    entry < !first, !first >\n    entry < !second, !second >\n  ], #02, [ #0A, #0B ] >\n]\n';

test('module types write labels and numbers, counted lists hold their items', async () => {
  const { at, bytes, first, second } = await build(TABLE);
  assert.deepEqual(bytes, [0, 2, ...big(first - at), 0, 3, ...big(second - at), 0, 5, 2, 0x0A, 0x0B]);
});

test('an empty counted list writes nothing, not a delimiter', async () => {
  const { bytes } = await build('table [\n  table < #$0000, [ ], #00, [ ] >\n]\n');
  assert.deepEqual(bytes, [0, 0, 0]);
});

test('! needs a struct member of a module type, and the type decides what it can write', async () => {
  await assert.rejects(build('table [\n  table < #$0000, [ ], !first, [ ] >\n]\n'), /needs a struct member of a module member type, not Byte/);
  await assert.rejects(build('table [\n  table < !first, [ ], #00, [ ] >\n]\n'), /a number/);
});
