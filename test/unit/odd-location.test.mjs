// OddLocation pointers (`!label`) calculated by the baserom module.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsmBlock, RomWriter } from '../../dist/index.mjs';

const oddLocation = { decode: (value, position) => value - position, encode: (location, position) => location + position };

function write(config, codec) {
  const root = { config: { memoryMode: 'Hi', cpuMode: 'Fast', ...config }, oddLocation: codec };
  const block = new AsmBlock();
  block.location = 4;
  block.objList = ['!target'];
  const out = new Uint8Array(8);
  RomWriter.parseAssembly(root, [block], { TARGET: 0x012340 }, {}, out);
  return [...out.subarray(4, 7)];
}

test('a pinned build writes the pointer of the module, from its position', () => {
  assert.deepEqual(write({ pinnedLayout: true }, oddLocation), [0x44, 0x23, 0x01]);
});

test('other builds, and modules without it, write the plain location', () => {
  assert.deepEqual(write({}, oddLocation), write({ pinnedLayout: true }, undefined));
  assert.notDeepEqual(write({}, oddLocation), [0, 0, 0]);
  assert.notDeepEqual(write({}, oddLocation), [0x44, 0x23, 0x01]);
});
