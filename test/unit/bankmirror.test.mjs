// The default bank mirror (config.bankMirror) and the `.bXX` suffix of references.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { Address, AddressType, ReferenceManager, parseBankMirror } from '../../dist/index.mjs';

const bank = (loc, mode, cpu, mirror) => Address.fromLocation(loc, mode, cpu, mirror).bank;
const suffix = (config, loc, type, snes) =>
  ReferenceManager.prototype.bankMirrorSuffix.call({ root: { config: { memoryMode: 'Hi', cpuMode: 'Fast', ...config } } }, loc, type, snes);

test('without a mirror the bank follows from the CPU mode', () => {
  assert.equal(bank(0x018000, 'Hi', 'Fast'), 0x81);
  assert.equal(bank(0x018000, 'Hi', 'Slow'), 0x01);
  assert.equal(bank(0x010000, 'Hi', 'Fast'), 0xC1);
  assert.equal(bank(0x018000, 'Lo', 'Fast'), 0x83);
});

test('the mirror sets the bank; the lower half of a HiROM bank stays in $C0+', () => {
  assert.equal(bank(0x018000, 'Hi', 'Fast', 0xC0), 0xC1);
  assert.equal(bank(0x018000, 'Hi', 'Fast', 0x00), 0x01);
  assert.equal(bank(0x010000, 'Hi', 'Fast', 0x00), 0xC1);
});

test('a suffix is written only where the ROM has another mirror', () => {
  assert.equal(suffix({}, 0x018000, AddressType.Address, 0xC18000), '.bC0');
  assert.equal(suffix({ bankMirror: 0xC0 }, 0x018000, AddressType.Address, 0xC18000), '');
  assert.equal(suffix({ bankMirror: 0xC0 }, 0x018000, AddressType.Address, 0x018000), '.b00');
});

test('bank bytes get a suffix only with bankMirror', () => {
  for (const type of [AddressType.Bank, AddressType.WBank]) {
    assert.equal(suffix({}, 0x018000, type, 0xC18000), '');
    assert.equal(suffix({ bankMirror: 0xC0 }, 0x018000, type, 0xC18000), '');
    assert.equal(suffix({ bankMirror: 0xC0 }, 0x018000, type, 0x818000), '.b80');
  }
});

test('bankMirror in config.json', () => {
  assert.equal(parseBankMirror(undefined), undefined);
  assert.equal(parseBankMirror('C0'), 0xC0);
  assert.equal(parseBankMirror('00'), 0);
  assert.throws(() => parseBankMirror('C1'), /bankMirror/);
});
