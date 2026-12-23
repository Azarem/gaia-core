// Dictionary replacement in strings and the size of bare pointers.
// usage: npm run build && node --test "test/unit/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { DbStringType, StringProcessor } from '../../dist/index.mjs';

const type = (entries, dictionaryOrder) => new DbStringType({
  name: 'String', delimiter: '`', layers: [{ map: [] }], dictionaryOrder,
  dictionaries: { words: { name: 'words', base: 0xC9, entries } },
});
const apply = (text, entries, order) => StringProcessor.applyDictionaries(text, type(entries, order));

test('the longest entry comes first by default', () => {
  assert.equal(apply('Cheese', ['es', 'se']), 'Che[C9]e');
  assert.equal(apply('abcd', ['ab', 'bcd']), 'a[CA]');
});

test('leftToRight takes the entry that fits first in the text', () => {
  assert.equal(apply('abcd', ['ab', 'bcd'], 'leftToRight'), '[C9]cd');
  assert.equal(apply('abc', ['ab', 'abc'], 'leftToRight'), '[CA]');
});

for (const order of ['longest', 'leftToRight']) {
  test(`${order}: labels and values inside a command are left alone`, () => {
    assert.equal(apply('is[FC:2,@this_is]is', ['is'], order), '[C9][FC:2,@this_is][C9]');
  });
  test(`${order}: an entry may hold a whole command`, () => {
    assert.equal(apply('a[82] b', ['[82] ', ' [82]'], order), 'a[C9]b');
    assert.equal(apply('a [82]b', ['[82] ', ' [82]'], order), 'a[CA]b');
  });
}

test('an unknown order is refused', () => {
  assert.throws(() => type(['a'], 'shortest'), /dictionaryOrder/);
});

test('dictionaryWordStart uses an entry only at the start of a word', () => {
  const t = new DbStringType({
    name: 'String', delimiter: '`', layers: [{ map: [] }], dictionaryWordStart: true,
    dictionaries: { words: { name: 'words', base: 0xC9, entries: ['the '] } },
  });
  assert.equal(StringProcessor.applyDictionaries('the other the', t), '[C9]other the');
  assert.equal(StringProcessor.applyDictionaries('bathe the ', t), 'bathe [C9]');
  assert.equal(StringProcessor.applyDictionaries('[82]the ', t), '[82][C9]');
});
