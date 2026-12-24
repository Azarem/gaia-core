// Game folders: a game as data, without a src/index.ts of its own.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gameModuleFromFiles, gameWorkspace, loadGameFolder, parseGameManifest, snes } from '../../dist/index.mjs';

const SHA = 'a'.repeat(40);
const manifest = (extra = {}) => ({
  format: 1, id: 'mini-game', title: 'Mini', version: '0.1.0', credits: [],
  regions: { us: { sha1: SHA }, jp: { sha1: SHA, extends: 'us' } }, ...extra,
});
const files = (extra = {}) => ({
  'game.json': manifest(),
  'regions/us/config.json': { memoryMode: 'Hi', gameTitle: 'US', nativeNmi: 'UsNmi', vectorFFE0: 1, entryPoints: [], allowCrossBank: ['a'] },
  'regions/us/structs.json': { a: { types: ['Byte'] }, b: { types: ['Word'] } },
  'regions/us/copdef.json': { Cop00: { id: 0 } },
  'regions/us/mnemonics.json': { 4096: 'hp' },
  'regions/us/blocks.json': { system: { boot: { start: 0, end: 4 } } },
  'regions/us/names/bank00.json': { 1: 'One' },
  'regions/us/names/bank01.json': { 65536: 'Two' },
  'notes/us/comments/bank00.json': { 1: 'note' },
  'notes/us/partNotes/bank00.json': { Main: 'us main', Boot: 'us boot', code_0080DF: 'by address' },
  'notes/jp/partNotes/bank01.json': { Boot: 'jp boot' },
  'regions/jp/config.json': { gameTitle: 'JP' },
  'regions/jp/structs.json': { b: { types: ['Address'] } },
  ...extra,
});

test('the main region takes its own files, names and notes merged', () => {
  const { module, byteExact, aliases } = gameModuleFromFiles(files(), 'us');
  assert.deepEqual(module.names, { 1: 'One', 65536: 'Two' });
  assert.deepEqual(module.comments, { 1: 'note' });
  assert.deepEqual(module.mnemonics, { ...snes.vectors, 4096: 'hp' });
  assert.deepEqual([module.rewrites, module.blockNotes, aliases], [{}, {}, {}]);
  assert.equal(byteExact, undefined);
});

test('a region inherits shared files entry by entry, and nothing tied to the other ROM', () => {
  const { module } = gameModuleFromFiles(files(), 'jp');
  assert.deepEqual(module.structs, { a: { types: ['Byte'] }, b: { types: ['Address'] } });
  assert.deepEqual(module.copdef, { Cop00: { id: 0 } });
  assert.deepEqual([module.blocks, module.names, module.comments], [{}, {}, {}]);
  assert.deepEqual(module.config, { memoryMode: 'Hi', gameTitle: 'JP' });
});

test('notes by name are shared, notes by address are not', () => {
  const us = gameModuleFromFiles(files(), 'us').module, jp = gameModuleFromFiles(files(), 'jp').module;
  assert.deepEqual(us.partNotes, { Main: 'us main', Boot: 'us boot', code_0080DF: 'by address' });
  assert.deepEqual([jp.partNotes, jp.comments], [{ Main: 'us main', Boot: 'jp boot' }, {}]);
});

test('own keeps a shared file from being inherited', () => {
  const m = manifest();
  m.regions.jp.own = ['copdef', 'structs'];
  const { module } = gameModuleFromFiles(files({ 'game.json': m }), 'jp');
  assert.deepEqual([module.copdef, module.structs], [{}, { b: { types: ['Address'] } }]);
});

test('wrong folders are refused', () => {
  assert.throws(() => gameModuleFromFiles(files(), 'eu'), /no region 'eu' \(it has us, jp\)/);
  assert.throws(() => gameModuleFromFiles(files({ 'regions/us/bloks.json': {} }), 'us'), /bloks\.json is not a file of format 1/);
  assert.throws(() => gameModuleFromFiles(files({ 'regions/us/names/bank02.json': { 1: 'x' } }), 'us'), /bank02\.json: 1 is also in .*bank00/);
  assert.throws(() => gameModuleFromFiles(files({ 'regions/us/blocks.json': [] }), 'us'), /must hold an object/);
  assert.throws(() => parseGameManifest(manifest({ format: 2 })), /format 2 is not supported/);
  assert.throws(() => parseGameManifest(manifest({ minCore: '99.0.0' })), /needs @gaialabs\/core 99\.0\.0/);
  assert.throws(() => parseGameManifest(manifest({ code: 'types/../../x.mjs' })), /code must be/);
  assert.throws(() => parseGameManifest(manifest({ regions: { jp: { sha1: SHA, extends: 'us' } } })), /not a region/);
  assert.throws(() => parseGameManifest(manifest({ regions: { us: { sha1: SHA }, jp: { sha1: SHA, extends: 'us', own: ['blocks'] } } })), /own lists 'blocks'/);
  const circle = manifest({ regions: { us: { sha1: SHA, extends: 'jp' }, jp: { sha1: SHA, extends: 'us' } } });
  assert.throws(() => gameModuleFromFiles(files({ 'game.json': circle }), 'us'), /us -> jp -> us/);
});

const onDisk = async (content, run) => {
  const root = mkdtempSync(join(tmpdir(), 'gaia-game-'));
  try {
    for (const [path, value] of Object.entries(content)) {
      const file = join(root, 'games', 'mini-game', path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    }
    await run(join(root, 'games', 'mini-game'), root);
  } finally { rmSync(root, { recursive: true, force: true }); }
};

test('a folder on disk gives the same module', () => onDisk(files({ 'patches/us/a.patch.asm': '' }), async folder => {
  const us = await loadGameFolder(folder, 'us'), jp = await loadGameFolder(folder, 'jp');
  assert.deepEqual(us.module, gameModuleFromFiles(files(), 'us').module);
  assert.deepEqual(jp.module, gameModuleFromFiles(files(), 'jp').module);
  assert.deepEqual([us.patchesDir, jp.patchesDir], [join(folder, 'patches', 'us'), undefined]);
}));

test('code runs only when it is allowed, and gets the region', () => onDisk(files({
  'game.json': manifest({ code: 'types/index.mjs' }),
  'types/index.mjs': 'export default region => ({ Ptr: { size: region === "us" ? 3 : 2 } });',
}), async folder => {
  await assert.rejects(loadGameFolder(folder, 'us'), /contains code \(types\/index\.mjs\)/);
  assert.equal((await loadGameFolder(folder, 'us', { allowCode: true })).module.memberTypes.Ptr.size, 3);
  assert.equal((await loadGameFolder(folder, 'jp', { allowCode: true })).module.memberTypes.Ptr.size, 2);
}));

test('local work stays outside the game folder', () => onDisk(files(), async (folder, root) => {
  const w = gameWorkspace(folder, 'us', {});
  assert.deepEqual([w.root, w.extractedDir, w.romVariable], [root, join(root, 'local', 'mini-game', 'extracted', 'us'), 'MINI_GAME_US_ROM']);
  assert.equal(gameWorkspace(folder, 'us', { GAIA_LOCAL: '../elsewhere' }).localDir, join(root, '..', 'elsewhere', 'mini-game'));
  assert.throws(() => gameWorkspace(folder, 'us', { GAIA_LOCAL: folder }), /must not lead into/);
}));
