import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyAssetDelta, encodeAssetDelta, packPatchAssets, unpackPatchAssets } from '../../dist/index.mjs';

/** Repeatable noise */
const noise = (length, seed) => Uint8Array.from({ length }, () => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0) >>> 16 & 0xFF);
const finder = sources => (_sha1, name) => sources.find(s => s.name === name)?.data;
const added = delta => Buffer.concat(delta.ops.filter(o => 'add' in o).map(o => Buffer.from(o.add, 'base64')));

test('an edited file holds only the new bytes', () => {
  const font = noise(4096, 1), edited = Uint8Array.from(font);
  edited.set(noise(32, 7), 1000);
  const sources = [{ name: 'other.bin', data: font.slice(100) }, { name: 'font.bin', data: font }];
  const delta = encodeAssetDelta('font.bin', edited, sources);
  assert.deepEqual(applyAssetDelta(delta, finder(sources)), edited);
  assert.deepEqual(delta.sources.map(s => s.name), ['font.bin']);
  assert.ok(added(delta).length <= 32);
});

test('a new file made of pieces of others stores none of them', () => {
  const sources = [{ name: 'a.bin', data: noise(2000, 2) }, { name: 'b.bin', data: noise(2000, 3) }];
  const own = noise(40, 9);
  const file = Buffer.concat([sources[0].data.subarray(64, 96), own, new Uint8Array(500), sources[1].data.subarray(33, 70), sources[0].data.subarray(1900)]);
  const delta = encodeAssetDelta('new.bin', file, sources);
  assert.deepEqual(Buffer.from(applyAssetDelta(delta, finder(sources))), file);
  assert.deepEqual(added(delta), Buffer.from(own));
});

test('new art is not tied to unrelated files that happen to match', () => {
  const bitmap = (seed, length) => { const n = noise(length, seed); return Uint8Array.from(n, (b, i) => i % 40 < 3 ? b & 3 : 0); };
  const sources = Array.from({ length: 20 }, (_, i) => ({ name: `gfx${i}.bin`, data: bitmap(i + 1, 4000) }));
  const logo = bitmap(99, 2000), delta = encodeAssetDelta('logo.bin', logo, sources);
  assert.deepEqual([delta.sources, delta.ops.some(op => 'copy' in op)], [[], false]);
  assert.deepEqual(applyAssetDelta(delta, () => undefined), logo);
});

test('zeros around a copy, empty files and files without a source', () => {
  const source = Buffer.concat([new Uint8Array(300), noise(50, 4), new Uint8Array(300)]);
  const sources = [{ name: 'a.bin', data: source }];
  for (const file of [Buffer.concat([new Uint8Array(20), noise(50, 4), new Uint8Array(900)]), Buffer.alloc(0), Buffer.from(noise(5, 5))]) {
    const delta = encodeAssetDelta('x.bin', file, sources);
    assert.deepEqual(Buffer.from(applyAssetDelta(delta, finder(sources))), file);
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
    assert.ok(file.equals(applyAssetDelta(delta, finder(sources))), `run ${run}`);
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

test('a missing source and a damaged delta are refused', () => {
  const sources = [{ name: 'a.bin', data: noise(100, 6) }];
  const delta = encodeAssetDelta('a.bin', sources[0].data, sources);
  assert.throws(() => applyAssetDelta(delta, () => undefined), /needs a\.bin/);
  assert.throws(() => applyAssetDelta({ ...delta, ops: [{ copy: [0, 50, 100] }] }, finder(sources)), /outside its sources/);
  assert.throws(() => applyAssetDelta({ ...delta, ops: [{ fill: [0, 100] }] }, finder(sources)), /not the file/);
});

test('folders: pack and unpack', t => {
  const root = mkdtempSync(join(tmpdir(), 'gaia-delta-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, data) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), data); };
  const sprite = Array.from({ length: 40 }, (_, i) => `  < #${i}, #$${(i * 977).toString(16)} >`).join('\n');
  put('extracted/menu/font.bin', noise(500, 1));
  put('extracted/menu/hero.sprite.asm', '; a note\n' + sprite.replaceAll('\n', ' ; {123}\n'));
  put('work/ui/font.bin', Buffer.concat([noise(500, 1), Buffer.from('new')]));
  put('work/hero.sprite.asm', sprite.replaceAll('\n', '\r\n') + '\r\n; mine');
  const [hero, font] = packPatchAssets(join(root, 'work'), join(root, 'extracted'), join(root, 'patches'));
  assert.deepEqual([font.file, font.added, hero.file, hero.added], ['ui/font.bin.delta.json', 3, 'hero.sprite.asm.delta.json', 7]);
  assert.equal(unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), 2);
  assert.deepEqual(readFileSync(join(root, 'out/ui/font.bin')), readFileSync(join(root, 'work/ui/font.bin')));
  assert.equal(readFileSync(join(root, 'out/hero.sprite.asm'), 'utf-8'), sprite + '\n; mine');

  // Other notes do not matter; another ROM file does, and then the finished file is kept
  put('extracted/menu/hero.sprite.asm', sprite);
  put('extracted/menu/font.bin', noise(400, 1));
  assert.throws(() => unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), /font\.bin\.delta\.json: needs font\.bin.*pack it again/);
  assert.equal(readFileSync(join(root, 'out/ui/font.bin')).length, 503);
  rmSync(join(root, 'patches/ui/font.bin.delta.json'));
  assert.equal(unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), 1);
});
