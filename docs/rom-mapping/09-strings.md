# 09 Strings

All text types are defined in `stringTypes.json`. None is built in. Each key becomes a type for parts, types and structs, also as `&Name`, `@Name`, `Name(A)` and `Name!`.

```json
{
  "DialogString": {
    "delimiter": "`",
    "terminator": 202,
    "layers": [{ "map": ["A", "B", null, "C"] }],
    "commands": {
      "END": { "id": 192, "types": [], "halt": true },
      "PAL": { "id": 195, "types": ["Byte"] },
      "N":   { "id": 203, "types": [], "newline": true }
    },
    "dictionaries": {
      "words": { "command": 214, "commandName": "LU1", "entries": ["Attack ", "Angel "] }
    }
  }
}
```

| Property | Meaning |
|---|---|
| `delimiter` | Character around the text in the `.asm`. Give each type its own, and one that is not in its character map |
| `terminator` | End byte. **Optional**: without one, a string ends at a `halt` command, at the next referenced string or at the end of the part, and the rebuild adds no byte |
| `greedyTerminator` | The extraction also takes directly following **repeats** of the end byte. The rebuild writes only one, so repeated end bytes change the size |
| `layers` | Byte → character maps, at least one |
| `commands` | Control codes |
| `dictionaries`, `dictionaryOrder`, `dictionaryWordStart` | Word compression |
| `modifiers` | Bytes that change the character before them (accents, dakuten) |

## Layers

| Property | Meaning |
|---|---|
| `map` | Characters by index. `null` is an unknown glyph |
| `base` | Byte value of the first entry |
| `on` | A byte that switches to this layer |
| `shiftBit` | One bit of the byte is not part of the index: the bits above it move down by one. With `4`, `$20` is index 16 |

An unmapped byte is kept as a value, `[F9]`, and rebuilds to the same byte. So a type is usable before its map is complete. Never guess a glyph: look at the font graphics.

The reverse is dangerous: **a character that is in no map disappears on rebuild without a message.** Check the size of edited text.

If two bytes show the same character, the rebuild can produce only one of them. Give the second byte another character, or leave it `null`.

## Commands

| Property | Meaning |
|---|---|
| `id` | Command byte |
| `types` | Operands: basic types and pointers, or counted ones, `Type[@N]` |
| `halt` | The string ends here |
| `delimiter` | End byte of a `Binary` operand |
| `newline` | Starts a new line in the `.asm`; changes nothing in the ROM |
| `subTypes` | More operands, chosen by the first operand (decimal keys) |
| `subNames` | Names for values of the first operand (decimal keys). The first operand must be a `Byte` |

```json
"S": { "id": 64, "types": ["Byte"], "subTypes": { "7": ["Byte", "Byte"], "17": ["Byte"] } }
```

With `subNames`, a two-byte command shows as one word. Values without a name stay numbers, and operands from `subTypes` follow the name:

```json
"FN": { "id": 246, "types": ["Byte"], "subTypes": { "106": ["Byte", "Address"] }, "subNames": { "90": "WalkUp", "106": "GoTo" } }
```

| Bytes | Text |
|---|---|
| `F6 5A` | `[WalkUp]` |
| `F6 5B` | `[FN:5B]` |
| `F6 6A FF …` | `[GoTo:FF,@label]` |

A name consists of letters, digits and `_`, does not start with a digit, and is used only once in the string type, command names included. The numbered form `[FN:5A]` still assembles.

An operand that repeats is written `Type[@N]`, as in a struct ([07](07-data-structs.md#counted-members)): operand N, counted from 0, says how often. N must be an earlier `Byte`, and the repeated type must have a fixed size:

```json
"WALK": { "id": 74, "types": ["Byte", "Byte", "Byte[@1]"] }
```

| Bytes | Text |
|---|---|
| `4A 20 03 01 02 03` | `[WALK:20,3,1,2,3]` |
| `4A 20 00` | `[WALK:20,0]` |

It also works in `subTypes`, where N counts over all operands, the first one included. When you add an item, change the count too: a count that does not fit its list stops the rebuild.

**A wrong operand size does not change the SHA-1.** The bytes after it are read as text or as other commands, and those rebuild to the same bytes. So take sizes from the handler code, and look at what follows each command: a "command" that only occurs right after another one is often an operand.

A command whose operands would run into the next string or past the part is written as its byte alone, for example `[40]`.

## Dictionaries

| Property | Meaning |
|---|---|
| `command` | Command byte in front of the index |
| `base` | Instead of `command`: each entry is one byte, starting at this value |
| `commandName` | Name in the text |
| `entries` | The texts |

On rebuild every entry found in a text is replaced by its code. Two things must match the original for the bytes to be equal:

1. **Order.** `dictionaryOrder: "longest"` (default) takes the longest entry anywhere in the string first. `"leftToRight"` goes through the text and takes the longest entry that fits at each place. With `ab` and `bcd`, `abcd` becomes `a`+`bcd` or `ab`+`cd`. If strings come back with another size, try the other. `dictionaryWordStart: true` uses an entry only at the start of a word (start of string, or after anything that is not a letter), as Quintet's packer does in Soul Blazer.
2. **Raw strings.** The dictionary's own words in the ROM must not be compressed with themselves. Type them raw with `!`: the pointer table is `&DialogString!`, its strings print as `` `Attack `! ``.

**Kanji** that take a prefix byte and an index are a dictionary with `command`, not a new feature (RS1: command 63, name `K`; Robotrek JP: three, commands 128–130). If a string stores a kanji in a form the dictionary would not choose, make it raw. There is no prefix-byte option in layers.

## Fixed size

`NameString(A)` is a field of `$A` bytes, padded with the end byte, or 0 without one. The number is **hex in a type name** and **decimal in the `.asm`** (`` `Albert`(10) ``). A table of names is one part of this type.

## Procedure

1. Find the text routine: break on writes to the tilemap or font upload, and read how it handles a byte.
2. Dump the font and build the map from the pictures.
3. Take commands and operand sizes from the routine's jump table.
4. Find the dictionary and its order.
5. Type one text bank, gate, then the rest.
6. Type the pointer tables (`&Name`, `@Name`); they give the strings their labels.

If the SHA-1 changes, compare sizes per string first. The usual causes are dictionary order, two bytes with one glyph, a missing raw mark, and an end byte that belongs to a command.

A game often has several systems (dialogue, menus, names). Give each its own type.

## Checks

- [ ] SHA-1 unchanged
- [ ] No `[XX]` value left that is a visible glyph
- [ ] Commands with addresses print labels
- [ ] Texts read correctly on screen for a sample of each type
