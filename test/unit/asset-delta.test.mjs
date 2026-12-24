import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyAssetDelta, encodeAssetDelta, packPatchAssets, readSpriteAsm, spriteAsmToBytes, spriteBytesToAsm, unpackPatchAssets } from '../../dist/index.mjs';

/** Repeatable noise */
const noise = (length, seed) => Uint8Array.from({ length }, () => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0) >>> 16 & 0xFF);
const added = delta => Buffer.concat(delta.ops.filter(o => 'add' in o).map(o => Buffer.from(o.add, 'base64')));

test('an edited file holds only the new bytes', () => {
  const font = noise(4096, 1), edited = Uint8Array.from(font);
  edited.set(noise(32, 7), 1000);
  const sources = [{ name: 'other.bin', data: font.slice(100) }, { name: 'font.bin', data: font }];
  const delta = encodeAssetDelta('font.bin', edited, sources);
  assert.deepEqual(applyAssetDelta(delta, sources), edited);
  assert.deepEqual(delta.sources.map(s => s.name), ['font.bin']);
  assert.ok(added(delta).length <= 32);
});

test('a new file made of pieces of others stores none of them', () => {
  const sources = [{ name: 'a.bin', data: noise(2000, 2) }, { name: 'b.bin', data: noise(2000, 3) }];
  const own = noise(40, 9);
  const file = Buffer.concat([sources[0].data.subarray(64, 96), own, new Uint8Array(500), sources[1].data.subarray(33, 70), sources[0].data.subarray(1900)]);
  const delta = encodeAssetDelta('new.bin', file, sources);
  assert.deepEqual(Buffer.from(applyAssetDelta(delta, sources)), file);
  assert.deepEqual(added(delta), Buffer.from(own));
});

test('new art is not tied to unrelated files that happen to match', () => {
  const bitmap = (seed, length) => { const n = noise(length, seed); return Uint8Array.from(n, (b, i) => i % 40 < 3 ? b & 3 : 0); };
  const sources = Array.from({ length: 20 }, (_, i) => ({ name: `gfx${i}.bin`, data: bitmap(i + 1, 4000) }));
  const logo = bitmap(99, 2000), delta = encodeAssetDelta('logo.bin', logo, sources);
  assert.deepEqual([delta.sources, delta.ops.some(op => 'copy' in op)], [[], false]);
  assert.deepEqual(applyAssetDelta(delta, []), logo);
});

test('zeros around a copy, empty files and files without a source', () => {
  const source = Buffer.concat([new Uint8Array(300), noise(50, 4), new Uint8Array(300)]);
  const sources = [{ name: 'a.bin', data: source }];
  for (const file of [Buffer.concat([new Uint8Array(20), noise(50, 4), new Uint8Array(900)]), Buffer.alloc(0), Buffer.from(noise(5, 5))]) {
    const delta = encodeAssetDelta('x.bin', file, sources);
    assert.deepEqual(Buffer.from(applyAssetDelta(delta, sources)), file);
  }
});

test('random files: the same bytes come back, and no piece of its source is stored', () => {
  let state = 12345;
  const random = n => { state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (state >>> 0) % n; };
  /** Noise with runs and repeats, of few or many different bytes, as in tiles, maps and text */
  const make = (length, values) => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length;) {
      const kind = random(8), count = random(60);
      if (kind === 0) { const value = random(values); for (let j = 0; j < count && i < length; j++) bytes[i++] = value; }
      else if (kind === 1 && i > 8) { const from = random(i); for (let j = 0; j < count && i < length; j++, i++) bytes[i] = bytes[from + j]; }
      else bytes[i++] = random(values);
    }
    return bytes;
  };
  for (let run = 0; run < 3000; run++) {
    const values = [2, 4, 16, 256][run % 4];
    const sources = Array.from({ length: 1 + random(4) }, (_, i) => ({ name: `f${i}`, data: make(random(2000), values) }));
    const parts = Array.from({ length: random(8) }, () => {
      const { data } = sources[random(sources.length)], at = random(data.length + 1);
      return random(3) ? data.slice(at, at + random(400)) : make(random(100), values);
    });
    const file = random(3) ? Buffer.concat(parts) : Buffer.from(sources[0].data);
    for (let edits = random(10); edits-- && file.length;) file[random(file.length)] = random(256);
    const delta = JSON.parse(JSON.stringify(encodeAssetDelta('f0', file, sources)));
    assert.ok(file.equals(applyAssetDelta(delta, sources)), `run ${run}`);
    for (const op of delta.ops) {
      const bytes = Buffer.from(op.add ?? '', 'base64');
      for (let at = 0; at + 16 <= bytes.length; at++) assert.ok(!Buffer.from(sources[0].data).includes(bytes.subarray(at, at + 16)), `run ${run}: stores a piece of its source`);
      for (let at = 0; at + 32 <= bytes.length; at++) {
        const piece = bytes.subarray(at, at + 32);
        if (new Set(piece).size >= 8) assert.ok(!sources.some(s => Buffer.from(s.data).includes(piece)), `run ${run}: stores a tile of another file`);
      }
    }
  }
});

const part = (x, tile) => `    sprite_part < #01, #${x}, #00, #00, #40, #$${tile} >   ;00`;
const spriteMap = (tile, names = 'sprite') => `-----\n\n${names}_list [\n  &${names}_a   ;00\n]\n\n${names}_a [\n  sprite-set < #$003B, &${names}_group >   ;00\n]\n\n${names}_group [\n  sprite-group < #3A, #40, #5C, #40, #F8, #F0, #01, #01, #F8, #10, #F0, #10, #03, [\n${part('10', '0302')}\n${part('20', '0304')}\n${part('30', tile)}\n  ] >\n]\n`;

test('a sprite map goes by its bytes, whatever the extract calls things', () => {
  const bytes = spriteAsmToBytes(spriteMap('0306'));
  assert.equal(Buffer.from(bytes).toString('hex'), '0240' + '3b000840ffff' + '3a405c40f8f00101f810f01003' + '01100000400203' + '01200000400403' + '01300000400603');
  assert.deepEqual(spriteAsmToBytes(spriteBytesToAsm(bytes)), bytes);
  assert.deepEqual(spriteAsmToBytes(spriteMap('0306').replace(/^(  sprite-set .*)$/m, '$1\n  sprite-end <  >')), bytes);
  assert.throws(() => spriteAsmToBytes('a [\n  LDA #$12\n]'), /line 2: .* is not sprite data/);

  const source = text => [{ name: 'hero.sprite.asm', data: Buffer.from(text) }];
  const delta = encodeAssetDelta('hero.sprite.asm', Buffer.from('; my hero\r\n; second line\r\n\r\n' + spriteMap('0999').replaceAll('\n', '\r\n')), source(spriteMap('0306')));
  assert.deepEqual([delta.sprite, delta.notes, delta.sources.length], [true, ['; my hero', '; second line'], 1]);
  assert.ok(delta.ops.reduce((n, op) => n + ('add' in op ? Buffer.from(op.add, 'base64').length : 0), 0) <= 2);
  // Another extract of the same ROM: other names, notes, address tags and number of lines, and even another file name
  const other = '; a long\n; note\n\n' + spriteMap('0306', 'other').replaceAll('  sprite', '\n  ; text\n  sprite').replaceAll(';00', ';00 ; {1234} note');
  const result = Buffer.from(applyAssetDelta(delta, [{ name: 'renamed.sprite.asm', data: Buffer.from(other) }])).toString();
  assert.match(result, /^; my hero\n; second line\n\n---+\n\nsprite_list \[/);   // the author's own labels
  assert.deepEqual(spriteAsmToBytes(result), spriteAsmToBytes(spriteMap('0999')));
  assert.throws(() => applyAssetDelta(delta, source(spriteMap('0307'))), /needs hero\.sprite\.asm/);
  // A map in a bank, in a file that is not called .sprite.asm; comments between the data are counted
  const banked = '; aura\n\n?BANK 17\n\n' + spriteMap('0999', 'aura').replace(';00\n', ';00 ; first\n');
  const inBank = encodeAssetDelta('spriteset.asm', Buffer.from(banked), source(spriteMap('0306')));
  assert.deepEqual([inBank.sprite, inBank.bank, inBank.names], [true, '17', { 0: 'aura_list', 2: 'aura_a', 8: 'aura_group' }]);
  assert.match(Buffer.from(applyAssetDelta(inBank, source(spriteMap('0306')))).toString(), /^; aura\n\n\?BANK 17\n\n---+\n\naura_list \[\n  &aura_a   ;00\n/);
  assert.equal(readSpriteAsm(banked).comments, 1);
  assert.throws(() => encodeAssetDelta('code.asm', Buffer.from('LDA'), []), /holds it as it is/);
});

test('a missing source and a damaged delta are refused', () => {
  const sources = [{ name: 'a.bin', data: noise(100, 6) }];
  const delta = encodeAssetDelta('a.bin', sources[0].data, sources);
  assert.throws(() => applyAssetDelta(delta, []), /needs a\.bin/);
  assert.throws(() => applyAssetDelta({ ...delta, ops: [{ copy: [0, 50, 100] }] }, sources), /outside its sources/);
  assert.throws(() => applyAssetDelta({ ...delta, ops: [{ fill: [0, 100] }] }, sources), /not the file/);
});

test('folders: pack and unpack', t => {
  const root = mkdtempSync(join(tmpdir(), 'gaia-delta-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, data) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), data); };
  put('extracted/menu/font.bin', noise(500, 1));
  put('extracted/menu/hero.sprite.asm', '; a note\n' + spriteMap('0306', 'hero'));
  put('work/ui/font.bin', Buffer.concat([noise(500, 1), Buffer.from('new')]));
  put('work/hero.sprite.asm', '; mine\r\n' + spriteMap('0999'));
  put('work/code.asm', 'code {\r\n  RTS ; mine\r\n}\r\n');
  put('patches/code.asm.delta.json', '{}');
  const [code, hero, font] = packPatchAssets(join(root, 'work'), join(root, 'extracted'), join(root, 'patches'));
  assert.deepEqual([font.file, font.added, hero.file, hero.added, code.file, code.added], ['ui/font.bin.delta.json', 3, 'hero.sprite.asm.delta.json', 2, 'code.asm', undefined]);
  assert.equal(readFileSync(join(root, 'patches/code.asm'), 'utf-8'), 'code {\n  RTS ; mine\n}\n');
  assert.equal(existsSync(join(root, 'patches/code.asm.delta.json')), false);
  assert.equal(unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), 2);
  assert.deepEqual(readFileSync(join(root, 'out/ui/font.bin')), readFileSync(join(root, 'work/ui/font.bin')));
  assert.deepEqual(spriteAsmToBytes(readFileSync(join(root, 'out/hero.sprite.asm'), 'utf-8')), spriteAsmToBytes(spriteMap('0999')));

  // Other notes do not matter; another ROM file does, and then the finished file is kept
  put('extracted/menu/hero.sprite.asm', spriteMap('0306'));
  put('extracted/menu/font.bin', noise(400, 1));
  assert.throws(() => unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), /font\.bin\.delta\.json: needs font\.bin.*pack it again/);
  assert.equal(readFileSync(join(root, 'out/ui/font.bin')).length, 503);
  rmSync(join(root, 'patches/ui/font.bin.delta.json'));
  assert.equal(unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), 1);
});
