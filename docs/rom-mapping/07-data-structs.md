# 07 Data and structs

The goal is no `Binary` part at the end. Each range is one of these:

1. a file ([10](10-files-graphics-audio.md)),
2. code ([06](06-code.md)),
3. an array of `Byte`, `Word` or pointers,
4. an array of a struct,
5. text ([09](09-strings.md)),
6. listed as unknown, with a reason ([below](#data-you-cannot-explain)).

## Types

| Type | Bytes | Meaning |
|---|---|---|
| `Byte`, `Word` | 1, 2 | Numbers |
| `Offset` | 2 | Address in a bank |
| `Address` | 3 | SNES address |
| `Location` | 3 | File offset, not a SNES address |
| a module type | any | A value one game computes in its own way, supplied by its baserom (`memberTypes`), see [08](08-references-and-banks.md#module-member-types) |
| `Binary` | any | Raw bytes |
| `Code`, `Branch` | any | Code; `Branch` is internal |

Every name in `structs.json` and `stringTypes.json` is a type too.

| Form | Meaning |
|---|---|
| `&Type` | 2-byte pointer to `Type` in the same bank |
| `&Type$1C` | The same, target in bank `$1C` (hex), which the code has fixed |
| `&Type$*1C` | The same, but the code takes the bank from the label (`#$*label`), so the target may move. `1C` is its bank in the original ROM |
| `&Type$$` | The same, target in the current data bank |
| `@Type` | 3-byte pointer |
| `Type[N]` | N items, **hex** |
| `Type(N)` | Fixed size of N bytes, **hex** (strings) |
| `Type[@N]` | Struct member: as many items as earlier member N (a `Byte`, `Word` or module number) says, **decimal** index. A list of plain values (`Byte[@1]`) is written on one line: `[ #00, #03 ]` |
| `~Type` | Soft: does not replace an existing type |
| `Type!` | Raw string, see [09](09-strings.md#dictionaries) |

`$N` after `&` names a bank, never a size.

A pointer type also types its target, so one good pointer table maps much of the data behind it. A 2-byte value of `$0000` or `$FFFF` without a bank hint stays a number.

`types.json` sets the type of an address that has no part of its own: `{ "50960": "&Code$2" }`. Remove entries that are no longer true. In Brain Lord 219 old `Binary` entries hid 980 instructions.

## Structs

```json
{
  "spawn-trigger": { "types": ["Word", "Word", "Word"], "delimiter": 65535 },
  "actor-def": { "types": ["Byte", "Byte", "Byte", "Code"] },
  "warp-def": { "types": ["scene-warp", "stair-warp"] }
}
```

| Property | Meaning |
|---|---|
| `types` | Members in order. A member can be another struct or a delimited list |
| `delimiter` | Value that ends a list of this struct. `256` and more is two bytes |
| `parent` | Makes this struct a variant of another |
| `discriminator` | On the parent: **byte offset** of the deciding value in the record. On a variant: the **value** that selects it |
| `discriminatorSize` | `2` for a 16-bit value. A value above 255 implies it |
| `discriminatorLogic` | `"="` (default) or `"&"` (any of the bits is set) |
| `null` | A value written as the word `null` |
| `tail` | Bytes skipped after each record. The rebuild writes **zeros** there, so use it only when they are zero |

### Find the layout from the reader

Take the layout from the code that reads the table, not from the look of the bytes. The step between records gives the size, `LDA` with M=1 or M=0 the width, use as an address the pointer kind, and a compare followed by an exit the end mark. Use a read breakpoint to find the code, see [03](03-emulator-and-tracing.md#finding-the-reader-of-a-table).

| Reader | Type |
|---|---|
| `LDA table,X` with an index ×2, result used as address | `&Type` |
| The same plus a bank byte read | `@Type` |
| `JSR (table,X)` | `&Code` |

### One part per table, not per record

**Nested structs and typed ranges are the default.** Core goes on reading a struct until its part ends or another type begins, and gives a label to every record that a typed pointer reaches. A range of thousands of records is one part.

- A sub-record that only its owner uses belongs into the owner's struct as a nested member.
- A piece that nothing refers to belongs to the record before it. It does not get its own part.
- Give a record its own part only when code or an untyped pointer names it.

Brain Lord first made one part per record, then merged 10,756 parts to 3,542 with `merge-ranges.mjs`.

### Counted members

```json
"frame_def": { "types": ["Byte", "frame_piece[@0]"] }
```

Member 0 holds the number of `frame_piece` items. The index is decimal, counts from 0, and must name an earlier `Byte` member of the same struct. A count of 0 gives an empty list.

The rebuild does not recalculate the count. When you add an item in the `.asm`, change the count too.

### Variants

```json
"event_script": { "discriminator": 0, "delimiter": 255, "types": ["Byte"] },
"ev_goto":   { "parent": "event_script", "discriminator": 2, "types": ["&event_script"] },
"ev_return": { "parent": "event_script", "discriminator": 6, "types": [] }
```

A record that starts with `02` is written as `ev_goto < ... >`. With `=`, a deciding value at the **start or end** of the record is hidden: it is not listed in the variant's `types`, and the rebuild writes it from the struct. In the middle it stays an ordinary member. A record that matches no variant uses the parent, so give the parent `types` that make the record visible, and look for such records: each is an unknown command.

With `&` logic the rebuild does not write the value by itself, so keep it as a visible member.

## Scripts

Map an interpreted script as variants: one struct per opcode, the operands as members, jump operands as pointers to the script type. RS1 generated its structs from the interpreter's opcode table (368 for event scripts, 257 for display objects). Two hints from there:

- An operand of variable length, such as an expression, is a nested list with its own delimiter. A `Binary` member with an end byte is wrong if that byte can occur inside: it did, in 1,422 blocks.
- Cut the script pool where the interpreter's flow ends, and type each run.

## Lists and their ends

| Written | Meaning on rebuild |
|---|---|
| `]` | Writes the delimiter of the record type |
| `]!` | Writes no delimiter: the list runs on into the next label, or the part ends there |
| `[ ]` | Empty list; writes only the delimiter |
| `[ #FF ]!` | Empty list with its delimiter as a value |

Core writes `]!` when a pointer leads into the middle of a list, which cuts it into two labels. An empty `[ ]` contains nothing that names its type. The rebuild takes the delimiter from the type of the part with that label in `blocks.json`, or else from the last struct written in a list before it. Where neither gives the right value, core writes `#FF` and `]!`; in files with transforms it always does. By hand, use `[ ]` only when you are sure of the delimiter.

When you add records to a list that ends with `]!`, they land in front of the list that follows it.

## Pointers into a list

| The pointer reaches | Use | Why |
|---|---|---|
| A later record of a data list (shared tail) | An address rewrite, `&label+N` | The list stays whole and keeps its end mark, and patches can extend it |
| A jump or call target in a script | A label of its own (default) | It is like code: an offset is hard to read and breaks when a record is inserted |
| An empty list of its own | A label (default) | There is no list to offset from |

Example, the thinker lists of Illusion of Gaia (`rewrites.json`: `"845810": 845802` gives the second line, because 845802 is `0x0CE7EA`):

```asm
  &thinker_spawn_0CE80C+4   ;01
  &thinker_spawn_0CE7EA+8   ;02
```

`+N` is hex and counts **bytes**. If you insert a record in front of the target, correct every `+N` behind it. Details in [08](08-references-and-banks.md#rewritesjson).

## Data you cannot explain

Keep a list, for example `docs/code/unknown-data.md`, generated from the database. RS1's has the columns part, block, address, size, entropy, type, reason and earlier note. It lists 74 parts with 27,000 bytes.

Before a part goes on the list: search for direct and computed references, watch it with a read breakpoint during a sweep, try decoding it as code, text and graphics, and check the known codecs. Then type it `Byte`, give a reason ("no reader found", "fill: all `$FF`", "read at computed offsets, layout open"), and leave it where it is.

Changing `Binary` to `Byte` without a reason only hides the gap.

## Checks

- [ ] SHA-1 unchanged after each new type
- [ ] Lists end where the reader stops
- [ ] No long runs of the parent struct in scripts
- [ ] No `Binary` part left, and the unknown list is current
