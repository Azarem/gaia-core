// The extraction marker (.extract-state.json) and the sweep of stale files.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXTRACT_STATE_FILE, assertExtractComplete, extractWithSweep, readExtractState, sweepStaleFiles, writeExtractState } from '../../dist/index.mjs';

/** A temporary tree with one file of an earlier run; console output is captured. */
async function withTree(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'gaia-extract-state-'));
  const { log, warn } = console, lines = [];
  console.log = console.warn = (...a) => { lines.push(a.join(' ')); };
  try {
    mkdirSync(join(dir, 'system'));
    writeFileSync(join(dir, 'system', 'old.asm'), 'old');
    utimesSync(join(dir, 'system', 'old.asm'), new Date(1e12), new Date(1e12));
    return await fn(dir, lines);
  } finally {
    Object.assign(console, { log, warn });
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a finished run sweeps files it did not write and marks the tree complete', () => withTree(async (dir) => {
  const result = await extractWithSweep(dir, 'tagged', async () => {
    assert.equal(readExtractState(dir).status, 'running');
    writeFileSync(join(dir, 'system', 'new.asm'), 'new');
  });
  assert.deepEqual(result, { removed: ['system/old.asm'], kept: 1 });
  assert.equal(existsSync(join(dir, 'system', 'old.asm')), false);
  const state = readExtractState(dir);
  assert.equal(state.status, 'complete');
  assert.equal(state.mode, 'tagged');
  assert.equal(state.files, 1);
  assertExtractComplete(dir, 'npm run extract');
}));

test('a run that throws keeps the old files and leaves the tree marked incomplete', () => withTree(async (dir) => {
  await assert.rejects(extractWithSweep(dir, 'plain', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(existsSync(join(dir, 'system', 'old.asm')), true);
  assert.throws(() => assertExtractComplete(dir, 'npm run extract'), /says 'running'.*run npm run extract/);
}));

test('a run that writes nothing deletes nothing', () => withTree(async (dir) => {
  assert.throws(() => sweepStaleFiles(dir, Date.now()), /refusing to sweep/);
  assert.equal(existsSync(join(dir, 'system', 'old.asm')), true);
}));

test('a missing marker only warns; an unreadable one is an error', () => withTree(async (dir, lines) => {
  assert.equal(readExtractState(dir), null);
  assertExtractComplete(dir, 'npm run extract');
  assert.match(lines.join('\n'), /has no \.extract-state\.json/);
  writeFileSync(join(dir, EXTRACT_STATE_FILE), '{');
  assert.throws(() => readExtractState(dir), /cannot be read/);
  writeExtractState(dir, { status: 'complete', mode: 'plain', startedAt: 'x' });
  assert.equal(readExtractState(dir).status, 'complete');
}));
