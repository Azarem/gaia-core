// Names for the first operand of a string command (subNames): reading, writing back, and the checks on the names.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { DbStringCommand, DbStringType, StringProcessor, StringReader } from '../../dist/index.mjs';

const FN = {
  id: 0xF6, types: ['Byte'],
  subTypes: { 88: ['Byte', 'Word'], 106: ['Byte', 'Address'] },
  subNames: { 5: 'SoundOff', 88: 'Run', 106: 'GoTo' },
};
const type = (commands = {}) => new DbStringType({
  name: 'Text', delimiter: '`', layers: [{ map: ['a', 'b', 'c'] }],
  commands: Object.fromEntries(Object.entries({ FN, END: { id: 0xF7, types: [], halt: true }, ...commands }).map(([name, c]) => [name, new DbStringCommand({ ...c, name })])),
});

function read(bytes, stringType) {
  const romDataReader = {
    position: 0, romData: Uint8Array.from(bytes),
    readByte() { return this.romData[this.position++]; },
    readUShort() { return this.readByte() | (this.readByte() << 8); },
    readAddress() { return this.readUShort() | (this.readByte() << 16); },
  };
  const blockReader = {
    _romDataReader: romDataReader, _partEnd: bytes.length, _referenceManager: { containsStruct: () => false },
    partCanContinue: () => romDataReader.position < bytes.length,
  };
  return new StringReader(blockReader).parseString(stringType, 0, false).string;
}

function write(text, stringType) {
  const context = { root: { stringDelimiterLookup: { '`': stringType } }, lineBuffer: `\`${text}\``, currentBlock: { objList: [], size: 0 } };
  new StringProcessor(context).consumeString('`');
  return { size: context.currentBlock.size, parts: context.currentBlock.objList.map((x) => (typeof x === 'string' ? x : [...x])) };
}

test('a named value is written as one word, others keep the number', () => {
  assert.equal(read([0, 0xF6, 5, 1, 0xF6, 6, 0xF7], type()), 'a[SoundOff]b[FN:6][END]');
});

test('operands of the sub-command follow the name', () => {
  assert.equal(read([0xF6, 88, 0xFC, 0x5E, 0, 0xF7], type()), '[Run:FC,5E][END]');
  assert.equal(read([0xF6, 106, 0xFF, 0x34, 0x12, 0xC6, 0xF7], type()), '[GoTo:FF,~C61234][END]');
});

test('names and numbers give the same bytes', () => {
  const t = type(), bytes = [0, 0xF6, 5, 0xF6, 88, 0xFC, 0x5E, 0, 0xF6, 6, 0xF7];
  assert.deepEqual(write('a[SoundOff][Run:FC,5E][FN:6][END]', t), { size: bytes.length, parts: [bytes] });
  assert.deepEqual(write('a[FN:5][FN:58,FC,5E][FN:6][END]', t), { size: bytes.length, parts: [bytes] });
});

test('an address after a name stays a reference', () => {
  assert.deepEqual(write('[GoTo:FF,@label][END]', type()), { size: 7, parts: [[0xF6, 106, 0xFF], '@label', [0xF7]] });
});

test('a name must be a word, unique, and stand for a byte', () => {
  const fn = (subNames, types = ['Byte']) => ({ FN: { id: 0xF6, types, subNames } });
  assert.throws(() => type(fn({ 5: 'Sound off' })), /cannot be a command name/);
  assert.throws(() => type(fn({ 5: '5th' })), /cannot be a command name/);
  assert.throws(() => type(fn({ '0x5': 'Five' })), /not a decimal byte/);
  assert.throws(() => type(fn({ 256: 'Big' })), /not a decimal byte/);
  assert.throws(() => type(fn({ 5: 'Same', 6: 'Same' })), /used twice/);
  assert.throws(() => type(fn({ 5: 'END' })), /used twice/);
  assert.throws(() => type(fn({ 5: 'Five' }, ['Word'])), /needs a Byte/);
});

// Counted operands (`Type[@N]`): as many items as an earlier operand says.
const WALK = { id: 0x4A, types: ['Byte', 'Byte', 'Byte[@1]'] };
const counted = (extra = {}) => type({ WALK, ...extra });

test('a counted operand is read as often as its count says', () => {
  assert.equal(read([0x4A, 0x20, 3, 1, 2, 3, 0, 0xF7], counted()), '[WALK:20,3,1,2,3]a[END]');
  assert.equal(read([0x4A, 0x20, 0, 1, 0xF7], counted()), '[WALK:20,0]b[END]');
});

test('a counted operand is written back to the same bytes', () => {
  const bytes = [0x4A, 0x20, 3, 1, 2, 3, 0, 0xF7];
  assert.deepEqual(write('[WALK:20,3,1,2,3]a[END]', counted()), { size: bytes.length, parts: [bytes] });
  assert.deepEqual(write('[WALK:20,0]b[END]', counted()), { size: 5, parts: [[0x4A, 0x20, 0, 1, 0xF7]] });
});

test('a count that does not fit its list is an error, not a broken string', () => {
  assert.throws(() => write('[WALK:20,3,1,2][END]', counted()), /asks for 5 operands, not 4/);
  assert.throws(() => write('[WALK:20,1,1,2][END]', counted()), /asks for 3 operands, not 4/);
});

test('counted words and addresses, more operands behind them, and lists of a named sub-command', () => {
  const t = counted({
    MIX: { id: 0x50, types: ['Byte', 'Word[@0]', 'Byte', 'Address[@2]'] },
    SUB: { id: 0x40, types: ['Byte'], subTypes: { 7: ['Byte', 'Byte[@1]'] }, subNames: { 7: 'Path' } },
  });
  const mix = [0x50, 2, 1, 0, 2, 0, 1, 0x34, 0x12, 0xC6, 0xF7];
  assert.equal(read(mix, t), '[MIX:2,1,2,1,~C61234][END]');
  assert.deepEqual(write('[MIX:2,1,2,1,@label][END]', t), { size: mix.length, parts: [mix.slice(0, 7), '@label', [0xF7]] });
  const sub = [0x40, 7, 2, 8, 9, 0x40, 6, 0xF7];
  assert.equal(read(sub, t), '[Path:2,8,9][SUB:6][END]');
  assert.deepEqual(write('[Path:2,8,9][SUB:6][END]', t), { size: sub.length, parts: [sub] });
});

test('a list that would run past the part is not read: the command byte stays a value', () => {
  assert.equal(read([0x4A, 0, 9, 1], counted()), '[4A]a[9]b');
});

test('a counted operand needs an earlier byte and a type with a size', () => {
  const bad = (types) => () => type({ BAD: { id: 1, types } });
  assert.throws(bad(['Byte[@0]']), /needs a Byte as operand 0/);
  assert.throws(bad(['Word', 'Byte[@0]']), /needs a Byte as operand 0/);
  assert.throws(bad(['Byte', 'Byte[@0]', 'Byte[@1]']), /needs a Byte as operand 1/);
  assert.throws(bad(['Byte', 'Binary[@0]']), /without a fixed size/);
  assert.throws(bad(['Byte', 'Binary', 'Byte[@0]']), /cannot follow a Binary/);
});
