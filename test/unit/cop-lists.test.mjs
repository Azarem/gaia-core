// COP operand lists whose length the operands give: a count from earlier operands, or an end item.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { CopCommandProcessor, CopDef, Byte, Word, LocationWrapper, expandCopParts } from '../../dist/index.mjs';

// Condition words until one with bit 15 set or the top four bits clear, then a code pointer (Terranigma COP $09)
const conditions = { repeat: ['Word'], until: [{ mask: 0x8000, value: 0x8000 }, { mask: 0xF000, value: 0 }] };
const ifFlags = new CopDef({ id: 0x09, name: 'IfFlags', parts: [conditions, '&Code'] });
// Low and high index, then a code pointer for each index (Terranigma COP $22)
const select = new CopDef({ id: 0x22, name: 'Select', parts: ['Byte', 'Byte', { repeat: ['&Code'], count: '@1-@0+1' }] });

/** Reads the operands of `def` from `bytes` (operands only, after the id); returns them and the bytes read. */
function read(def, bytes) {
  const rom = Uint8Array.from([...bytes, 0, 0, 0, 0]);
  const romDataReader = { romData: rom, position: 0 };
  romDataReader.readByte = () => rom[romDataReader.position++];
  romDataReader.readUShort = () => romDataReader.readByte() | (romDataReader.readByte() << 8);
  const noted = [];
  const blockReader = {
    _romDataReader: romDataReader,
    _root: { config: { memoryMode: 'Hi' }, rewrites: {} },
    _currentAsmBlock: {},
    noteType: (location, type) => noted.push([location, type]),
  };
  const processor = Object.create(CopCommandProcessor.prototype);
  Object.assign(processor, {
    _blockReader: blockReader, _romDataReader: romDataReader,
    _transformProcessor: { getTransform: () => null, applyTransform: (x, op) => op },
  });
  const operands = [];
  processor.parseCopCommand(def, operands, { value: {} });
  return { operands, size: romDataReader.position, noted };
}

const kinds = operands => operands.map(o => o instanceof LocationWrapper ? 'loc' : o instanceof Word ? `w${o.value.toString(16)}` : o instanceof Byte ? `b${o.value.toString(16)}` : String(o));

test('an until list reads up to and with its end item', () => {
  // $2010 (AND) goes on, $4011 (OR) goes on, $0012 ends; then the pointer
  const r = read(ifFlags, [0x10, 0x20, 0x11, 0x40, 0x12, 0x00, 0x34, 0x92]);
  assert.deepEqual(kinds(r.operands), ['w2010', 'w4011', 'w12', 'loc']);
  assert.equal(r.size, 8);
  // bit 15 ends at once
  assert.deepEqual(kinds(read(ifFlags, [0x05, 0x80, 0x34, 0x92]).operands), ['w8005', 'loc']);
});

test('a counted list takes its count from earlier operands', () => {
  const r = read(select, [0x02, 0x04, 0x00, 0x90, 0x10, 0x90, 0x20, 0x90]);
  assert.deepEqual(kinds(r.operands), ['b2', 'b4', 'loc', 'loc', 'loc']);
  assert.equal(r.size, 8);
  assert.equal(r.noted.length, 3);
  assert.deepEqual(kinds(read(select, [0x07, 0x07, 0x00, 0x90]).operands), ['b7', 'b7', 'loc']);
  // a count below 0 (data decoded as code): the list and what follows are not read, and the code ends there
  const bad = read(select, [0x06, 0x04, 0x00, 0x90]);
  assert.deepEqual(kinds(bad.operands), ['b6', 'b4']);
  assert.equal(bad.size, 2);
  assert.deepEqual(bad.noted, [[2, '~Branch']]);
});

test('an until list without an end within 256 items ends the command and the code', () => {
  const r = read(ifFlags, new Array(600).fill(0x10));
  assert.deepEqual(r.operands, []);
  assert.deepEqual(r.noted, [[0, '~Branch']]);
  // the end item may be the 256th
  const words = [...new Array(255).fill([0x10, 0x10]).flat(), 0x12, 0x00, 0x34, 0x92];
  assert.equal(read(ifFlags, words).operands.length, 257);
});

test('list definitions are checked', () => {
  const def = parts => new CopDef({ id: 1, name: 'x', parts });
  assert.throws(() => def([{ repeat: ['Word'] }]), /either "count" or "until"/);
  assert.throws(() => def([{ repeat: ['&Code'], until: [{ mask: 1, value: 1 }] }]), /must be Byte or Word/);
  assert.throws(() => def([{ repeat: ['Word'], count: '@0' }]), /before the list/);
  assert.throws(() => def(['&Code', { repeat: ['Word'], count: '@0' }]), /before the list/);
  assert.throws(() => def(['Byte', { repeat: ['Word'], count: '@0*2' }]), /sum of @N/);
  def(['Byte', { repeat: ['Word', '&Code'], count: '@0' }]);
});

test('operand types of an assembled command, lists written out', () => {
  assert.deepEqual(expandCopParts(ifFlags.parts, [0x2010, 0x12, undefined]), ['Word', 'Word', '&Code']);
  assert.deepEqual(expandCopParts(ifFlags.parts, [0x8005, undefined]), ['Word', '&Code']);
  assert.equal(expandCopParts(ifFlags.parts, [0x2010, undefined]), undefined);
  assert.deepEqual(expandCopParts(select.parts, [2, 3, undefined, undefined]), ['Byte', 'Byte', '&Code', '&Code']);
  assert.equal(expandCopParts(select.parts, [2, 3, undefined]), undefined);
  // plain parts: as before, the count of the operands must match
  assert.deepEqual(expandCopParts(['Word', '&Code'], [1, undefined]), ['Word', '&Code']);
  assert.equal(expandCopParts(['Word', '&Code'], [1]), undefined);
});
