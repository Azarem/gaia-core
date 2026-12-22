// Names for direct page operands: following D, choosing the address, and the per-chunk define.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressingModeHandler, BlockReader, Byte, DirectByte, Word, Address } from '../../dist/index.mjs';

const track = BlockReader.prototype.trackDirect;
const reset = BlockReader.prototype.resetDirect;
const resolve = BlockReader.prototype.resolveDirect;

function reader(part) {
  const r = { _currentAsmBlock: part };
  reset.call(r);
  return r;
}
const run = (r, ops) => { for (const [mnem, mode, operands = []] of ops) track.call(r, mnem, mode, operands); return r._direct; };

test('D starts at the value set for the part', () => {
  assert.equal(reader({ direct: 0 })._direct, 0);
  assert.equal(reader({ direct: 0x1000 })._direct, 0x1000);
  assert.equal(reader({})._direct, undefined);
});

test('TCD takes a constant loaded just before it', () => {
  assert.equal(run(reader({ direct: 0 }), [['LDA', 'Immediate', [new Word(0x1000)]], ['TCD', 'Implied']]), 0x1000);
  // anything between the load and TCD makes D unknown
  assert.equal(run(reader({ direct: 0 }), [['LDA', 'Immediate', [new Word(0x1000)]], ['TXA', 'Implied'], ['TCD', 'Implied']]), undefined);
  // an 8-bit load does not give the high byte
  assert.equal(run(reader({ direct: 0 }), [['LDA', 'Immediate', [new Byte(0x10)]], ['TCD', 'Implied']]), undefined);
});

test('PHD and PLD restore D', () => {
  assert.equal(run(reader({ direct: 0 }), [['PHD', 'Stack'], ['TXA', 'Implied'], ['TCD', 'Implied'], ['PLD', 'Stack']]), 0);
  assert.equal(run(reader({ direct: 0 }), [['PLD', 'Stack']]), undefined);
});

test('PLD takes a constant pushed just before it', () => {
  assert.equal(run(reader({ direct: 0x1000 }), [['PEA', 'Absolute', [new Address(0x81, 0, 'Hi', true)]], ['PLD', 'Stack']]), 0);
  assert.equal(run(reader({ direct: 0 }), [['LDA', 'Immediate', [new Word(0x300)]], ['PHA', 'Stack'], ['PLD', 'Stack']]), 0x300);
});

test('a part without a value is not followed', () => {
  const r = reader({});
  assert.equal(run(r, [['LDA', 'Immediate', [new Word(0x1000)]], ['TCD', 'Implied']]), undefined);
});

test('the address of an operand: D + nn, indexed only with a slot base', () => {
  const operand = (mode, part, direct, value = 0x21) => {
    const blockReader = { _currentAsmBlock: part, _direct: direct, _romDataReader: { readByte: () => value } };
    const handler = Object.create(AddressingModeHandler.prototype);
    Object.assign(handler, { _blockReader: blockReader, _dataReader: blockReader._romDataReader });
    const operands = [];
    handler.handleDirectPageMode(mode, operands);
    return operands[0];
  };
  const plain = operand('DirectPage', { direct: 0x1000 }, 0x1000);
  assert.ok(plain instanceof DirectByte);
  assert.equal(plain.value, 0x21);
  assert.equal(plain.address, 0x1021);
  assert.equal(operand('DirectPageIndirectLongIndexedY', { direct: 0 }, 0).address, 0x21);
  assert.ok(!(operand('DirectPageIndexedX', { direct: 0 }, 0) instanceof DirectByte));
  assert.equal(operand('DirectPageIndexedX', { direct: 0, index: 0x0F00 }, 0).address, 0x0F21);
  // D not known, or no value for the part: a plain byte
  assert.ok(!(operand('DirectPage', { direct: 0 }, undefined) instanceof DirectByte));
  assert.ok(!(operand('DirectPage', {}, 0) instanceof DirectByte));
});

test('the name and its define; a second byte for the same name keeps the number', () => {
  const r = { _root: { mnemonics: { 0x1021: 'actor_x', 0x22: 'pair+1' } }, _currentChunk: { mnemonics: {} } };
  const a = new DirectByte(0x21, 0x1021);
  resolve.call(r, a);
  assert.equal(a.label, 'D_actor_x');
  assert.equal(r._currentChunk.mnemonics.D_actor_x, '21');
  const b = new DirectByte(0x21, 0x1021);
  resolve.call(r, b);
  assert.equal(b.label, 'D_actor_x');
  const c = new DirectByte(0x41, 0x1021);
  resolve.call(r, c);
  assert.equal(c.label, undefined);
  const d = new DirectByte(0x22, 0x22);
  resolve.call(r, d);
  assert.equal(d.label, 'D_pair+1');
  assert.equal(r._currentChunk.mnemonics.D_pair, '21');
  const e = new DirectByte(0x30, 0x30);
  resolve.call(r, e);
  assert.equal(e.label, undefined);
});
