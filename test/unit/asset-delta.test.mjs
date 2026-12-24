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
  const file = Buffer.concat([sources[0].data.subarray(64, 96), own, new Uint8Array(500), sources[1].data.subarray(33, 49), sources[0].data.subarray(1900)]);
  const delta = encodeAssetDelta('new.bin', file, sources);
  assert.deepEqual(Buffer.from(applyAssetDelta(delta, finder(sources))), file);
  assert.deepEqual(added(delta), Buffer.from(own));
});

test('zeros around a copy, empty files and files without a source', () => {
  const source = Buffer.concat([new Uint8Array(300), noise(50, 4), new Uint8Array(300)]);
  const sources = [{ name: 'a.bin', data: source }];
  for (const file of [Buffer.concat([new Uint8Array(20), noise(50, 4), new Uint8Array(900)]), Buffer.alloc(0), Buffer.from(noise(5, 5))]) {
    const delta = encodeAssetDelta('x.bin', file, sources);
    assert.deepEqual(Buffer.from(applyAssetDelta(delta, finder(sources))), file);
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
  put('extracted/menu/hero.sprite.asm', sprite);
  put('work/ui/font.bin', Buffer.concat([noise(500, 1), Buffer.from('new')]));
  put('work/hero.sprite.asm', sprite.replaceAll('\n', '\r\n') + '\r\n; mine');
  const [hero, font] = packPatchAssets(join(root, 'work'), join(root, 'extracted'), join(root, 'patches'));
  assert.deepEqual([font.file, font.added, hero.file, hero.added], ['ui/font.bin.delta.json', 3, 'hero.sprite.asm.delta.json', 7]);
  assert.equal(unpackPatchAssets(join(root, 'patches'), join(root, 'extracted'), join(root, 'out')), 2);
  assert.deepEqual(readFileSync(join(root, 'out/ui/font.bin')), readFileSync(join(root, 'work/ui/font.bin')));
  assert.equal(readFileSync(join(root, 'out/hero.sprite.asm'), 'utf-8'), sprite + '\n; mine');
});
