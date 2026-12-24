# 08 References and banks

A baserom can be edited only if references are labels. A plain number rebuilds to the same ROM today, and breaks when its target moves.

## Notation

| Prefix | Bytes | Meaning |
|---|---|---|
| `&label` | 2 | Address inside a bank |
| `@label` | 3 | Address with bank |
| `^label` | 1 | Bank only |
| `*label` | 2 | Bank only, as a word |
| `%label` | 3 | File offset |
| `!label` | any | Computed by the module member type of its struct member, see [below](#module-member-types) |

Instructions add `$` or `#$`: `LDA $&table,X`, `JSL $@routine`, `LDA #$&table`, `LDA #$^table`. An address loaded one byte at a time uses `LDA #$<table` (low byte) and `LDA #$>table` (high byte, bits 8-15). `<` and `>` work only in instruction operands: in data they open and close a struct. `label+N` and `label-N` are hex byte offsets. `label+M` points at the marker `[::]` in a string. `block.label` is only for reading; the rebuild ignores the block name.

`$&` never leaves its bank. It is correct only while both ends share one.

## labels.json

Tells core how to read **one** operand. The key is the decimal file offset of the **operand**: for `LDA #$8123` at 33882, the key is `33883`.

| Value | Operand | Meaning |
|---|---|---|
| `""` | 2 bytes | Address in the bank of this code |
| `"$C3"` | 2 bytes | Address in bank `$C3` (hex) |
| `"^0A8000"` | 1 byte | Bank of file offset `0x0A8000` |
| `"*0A8000"` | 2 bytes | The same, as a word |
| `"<0A8000"` | 1 byte | Low byte of the address of file offset `0x0A8000` |
| `">0A8000"` | 1 byte | High byte (bits 8-15) of that address |
| Any other text, such as `"#$0000"` | | Written as it is |

`^`, `*`, `<` and `>` need exactly six hex digits, and these are a **file offset**, not a SNES address.

A pointer that code builds from two numbers needs two entries:

```asm
    LDA #$&enemy_table     ; "$C3"
    STA $10
    LDA #$^enemy_table     ; "^03A000"
    STA $12
```

Written byte by byte (a DMA source, for example), it needs three:

```asm
    LDA #$<enemy_table     ; "<03A000"
    STA $A1T4L
    LDA #$>enemy_table     ; ">03A000"
    STA $A1T4H
    LDA #$^enemy_table     ; "^03A000"
    STA $A1B4
```

### Bank numbers in code

Every bank loaded as a number (`LDA #$C5`, `PEA`, a compare, an `MVN` operand) breaks when its target moves. Convert them all.

**Generate the file; do not write it by hand.** `propose-labels.mjs` in Brain Lord and RS1 finds pairs of loads that are stored to `p` and `p+2` in one straight run of instructions, and accepts a pair only if its target is known. Brain Lord got 4,542 entries this way.

Exceptions that no rule finds go into a spec which the generator reads (Brain Lord: `plans/mapping/specs/p14-bank-numbers.json`), with address and target. A later run then keeps them.

- Code that picks a target from a table: name any one of the targets. They must share a bank anyway, because the table holds 2-byte pointers.
- Numbers `$7E` and `$7F` are RAM, and many others are masks or counts. Do not convert those.

Use `labels.json` for single operands, and a bank hint on the type (`&Code$2`) for a whole table.

## rewrites.json

```json
{ "845806": 845802 }
```

A reference to the first offset is written as the label at the second plus the distance: `&thinker_spawn_0CE7EA+4`. Both are decimal file offsets.

- The second offset must have a label, otherwise the extraction stops with "Rewrite reference not found".
- It applies to **every** reference to that address, not to one pointer.
- Uses: shared tails of data lists ([07](07-data-structs.md#pointers-into-a-list)), pointers into the middle of a table or a graphics file, tables addressed before their first entry.
- `+N` is a fixed number of bytes. When the size in front of the target changes, correct it.

### MVN and MVP take no offset

The operand of a block move accepts a bank number or `^label`, also with a `.bC0` suffix, but no `+N`. The rebuild then finds no matching form. For a target inside a part, let the bank byte name the part itself: the bank is the same.

## Bank mirrors

The same ROM byte is visible in several banks. The rebuild computes the bank from the label's place:

| Mapping | Bank written |
|---|---|
| LoROM | `$80+` with FastROM, `$00+` with SlowROM |
| HiROM, lower 32 KB of a bank | Always `$C0+` |
| HiROM, upper 32 KB | `$80+` with FastROM, `$00+` with SlowROM |

Where the ROM used another mirror, the extraction adds a suffix with the high two bits: `$@routine.bC0`, `.b80`, `.b40`, `.b00`. The suffix keeps the rebuild exact while the reference still follows its label.

If most references carry the same suffix, set it as the default: `"bankMirror": "C0"`. Only the exceptions keep one. In Brain Lord 8,168 suffixes went and 53 stayed.

**HiROM games that use `$C0`–`$FF` for everything need `bankMirror` for `^` references.** Only with it do `^label` and `*label` carry suffixes. Without it, a bank byte for the upper half of a bank is written as `$80+`.

## Tables of offsets

Some tables hold offsets from an origin instead of addresses. `base` on the **block** makes every 2-byte pointer in it `target − (block start − base)`. So `base` = block start − origin.

RS1's command pool counts from two origins, so its table is two blocks with their own `base`. Such a block must keep its place (`pinnedLayout`) and must not have holes.

## transforms.json

Regular expressions applied to the text of a block after extraction. Last resort: they are not checked, they can stop matching when a note is added, and they turn the automatic empty-list notation off for the file. Use a label, rewrite, type or struct first.

Never use them to change the game. The extracted text must show what the ROM contains; put changes in a patch (`Label#offset` replaces single values, see [patch development](../patch-development.md#transforms-vs-overrides)). `merge` refuses notes that would break a transform.

## Checks

- [ ] No bank number left in code whose target is ROM
- [ ] No `$@` followed by six hex digits, unless the target really has no label
- [ ] SHA-1 unchanged after each batch
- [ ] Only a few `.bXX` suffixes, and you know why each is there
- [ ] A test that moves one movable block still boots

## Module member types

A value whose calculation belongs to one game lives in its baserom, not in core: a pointer counted in half banks, an offset from the start of a table, a size, a number stored high byte first. The module supplies such types by name, and `structs.json` uses the names like built-in types:

```ts
export const db: DbGameRomModule = { /* ... */ memberTypes: { MapPointer: { size: 3, target: 'Binary', read(rom, position, context) { /* ... */ }, write(target, position, context) { /* ... */ } } } };
```

| Field | Meaning |
|---|---|
| `size` | Bytes in the ROM |
| `target` | Type of what a reference leads to, for extraction (a struct or `Binary`); leave it out when the targets are parts or files already |
| `read(rom, position, context)` | Extraction: `{ target }`, a ROM location written as `!label`, or a plain number |
| `write(target, position, context)` | Rebuild of `!label`: the bytes, as they go in the ROM. `target.size` is the size of the file the label names. Throw for a target the game cannot reach |
| `encode(value)` | Optional: the bytes of a plain number (`#$0047`); without it a number is written little-endian |

`context` holds `part.location` (the start of the blocks.json part that holds the value, so a table's start), `members` (extraction: the members of the struct read before it, numbers or `{ target }`), `pinned` (`pinnedLayout`), `memoryMode`, and `address(location)`, the CPU address the rebuild writes for a 3-byte pointer.

`!` is an error outside a struct member of a module type. Models: `src/map-pointer.ts` in `gaia-robotrek-baserom` (map-list pointers; a pinned build writes the game's count, others the plain address for a patched loader) and `src/sound-types.ts` in `gaia-brainlord-baserom` (big-endian offsets counted over upper halves, sizes of files, counts).
