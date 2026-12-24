// `?NOBANK`, and the rebuild that fails on a 2-byte reference to another bank.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkFile, DbRootUtils, RomWriter, snes, parseBankHint } from '../../dist/index.mjs';

const copdef = {
  near: { id: 1, parts: ['&Code'] }, fixed: { id: 2, parts: ['&Code$1'] }, follows: { id: 3, parts: ['&Code$*1'] },
  data: { id: 4, parts: ['&Code$$'] }, far: { id: 5, parts: ['Byte', 'Word'] },
  table: { id: 6, parts: ['Byte', 'Byte', { repeat: ['&Code$1'], count: '@1-@0+1' }] },
};
/** LoROM, two files; `Target` is pinned to bank 2. */
const build = async (code, { patch, config, target = '?BANK 02\nTarget {\n RTS\n}\n' } = {}) => {
  const root = DbRootUtils.fromGameModule({
    config: { memoryMode: 'Lo', cpuMode: 'Slow', compression: '', ...config },
    files: {}, blocks: {}, groups: {}, structs: {}, labels: {}, names: {}, rewrites: {}, transforms: {}, overrides: {},
    mnemonics: {}, strings: {}, types: {}, headers: [], addrModes: snes.addressingModes, copdef,
    fileTypes: { Block: { extension: 'asm', type: 'Block', isBlock: true }, Patch: { extension: 'patch.asm', type: 'Patch', isPatch: true } },
  });
  const file = (ext, name, textData) => Object.assign(new ChunkFile(root.fileExtLookup[ext], name), { textData });
  const files = [file('asm', 'source', `?BANK 01\nSource {\n ${code}\n RTL\n}\n`), file('asm', 'target', target)];
  if (patch) files.push(file('patch.asm', 'free', patch));
  await new RomWriter(root).repack(files);
  return Object.fromEntries(files.map(f => [f.name, f.location >> 15]));
};
const fails = (code, options, message = /to another bank/) => assert.rejects(build(code, options), message);

test('the bank of a pointer type', () => {
  assert.equal(parseBankHint('&Code'), undefined);
  assert.deepEqual(parseBankHint('&String$8'), { kind: 'fixed', bank: 8 });
  assert.deepEqual(parseBankHint('&String$*B'), { kind: 'label', bank: 11 });
  assert.deepEqual(parseBankHint('&String$$'), { kind: 'data' });
  assert.throws(() => parseBankHint('&String$x'), /Invalid bank/);
});

test('calls and COP operands into another bank fail and name both labels', async () => {
  await fails('JSR $&Target', {}, /source\.Source: JSR &target\.Target is in bank \$02, not in bank \$01/);
  await fails('JMP $&Target');
  await fails('COP [near] ( &Target )');
  // an operand of a list has the type of its list
  await fails('COP [table] ( #00, #01, &Source, &Target )', {}, /\(&Code\$1 of table\)/);
  await build('COP [table] ( #00, #00, &Source )');
  await build('JSL $@Target');
  await build('LDA #$&Target');
  await build('JSR $&Target', { config: { allowCrossBank: ['Source'] } });
});

test('a declared bank is compared with the bank of the target', async () => {
  await fails('COP [fixed] ( &Target )', {}, /not in bank \$01 \(&Code\$1 of fixed\)/);
  await build('COP [fixed] ( &Target )', { target: '?BANK 01\nTarget {\n RTS\n}\n' });
  await build('COP [follows] ( &Target )');
  await build('COP [data] ( &Target )');
  await build('COP [far] ( ^Target, &Target )');
});

test('?NOBANK frees a file', async () => {
  assert.equal((await build('NOP')).target, 2);
  assert.notEqual((await build('NOP', { patch: "?NOBANK 'target'\n" })).target, 2);
});

test('?NOBANK that separates two files fails', async () => {
  const near = '?BANK 01\nTarget {\n RTS\n}\n';
  await build('JSR $&Target', { target: near });
  await fails('JSR $&Target', { target: near, patch: "?NOBANK 'source'\n" }, /free removed a bank with \?NOBANK/);
  await fails('LDA $&Target, X', { target: near, patch: "?NOBANK 'source'\n" });
});

test('wrong use of ?NOBANK', async () => {
  await fails('NOP', { patch: "?NOBANK 'nothing'\n" }, /does not exist: 'nothing'/);
  await fails('NOP', { patch: '?NOBANK\n' }, /without a file name/);
  await fails('NOP', { target: "?NOBANK 'source'\nTarget {\n RTS\n}\n" }, /is for patches/);
});
