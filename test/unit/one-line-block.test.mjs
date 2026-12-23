// A block that opens and closes on the line of its instruction.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { Assembler, ChunkFile, DbRootUtils, snes } from '../../dist/index.mjs';

const root = DbRootUtils.fromGameModule({
  config: {}, files: {}, blocks: {}, groups: {}, structs: {}, labels: {}, names: {}, rewrites: {}, transforms: {}, overrides: {},
  mnemonics: {}, strings: {}, types: {}, headers: snes.headers, addrModes: snes.addressingModes,
  fileTypes: { Patch: { extension: 'patch.asm', type: 'Patch', isPatch: true } },
  copdef: { Wait: { id: 0x10, parts: ['Word', '&Code'] } },
});
const parse = text => {
  const file = new ChunkFile(root.fileExtLookup['patch.asm'], 'test');
  file.textData = text;
  const blocks = new Assembler(root, file, []).parseAssembly().blocks.filter(b => b.label);
  return JSON.parse(JSON.stringify(blocks.map(b => [b.label, b.size, b.objList.map(o => [o.code, o.size, o.operands])])));
};

for (const line of ['LDA #$CFFC', 'LDA #$12', 'LDA $7F0014, X', 'JSL $@other', 'BRA other', 'NOP', 'COP [Wait] ( #$8000, &other )']) {
  test(`${line}: one line gives the same as three`, () => {
    const three = parse(`first#3 {\n    ${line}\n}\n\nsecond#A {\n    RTL\n}\n`);
    assert.equal(three.length, 2);
    assert.deepEqual(parse(`first#3 { ${line} }   ;note\nsecond#A { RTL }\n`), three);
    assert.deepEqual(parse(`first#3 {\n    ${line} }\n\nsecond#A {RTL}\n`), three);
  });
}
