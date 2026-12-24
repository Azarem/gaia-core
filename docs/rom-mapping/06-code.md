# 06 Code

## How extraction finds code

Core starts from the parts in `blocks.json` and the names, types and overrides, then follows branches, calls and typed pointers. It tracks M, X, the data bank and the stack on the way. It gives labels to whatever it reaches inside your blocks, so you declare ranges and types, not every routine.

Every range you want extracted must be inside a block or file. What is in neither is not in the rebuild.

## blocks.json

```json
{
  "system": {
    "boot": { "start": 32768, "end": 33901, "type": "Code", "scene": "engine" },
    "diary_menu": {
      "scene": "diary_menu",
      "movable": true,
      "parts": {
        "DiaryMenu": { "start": 778807, "end": 778956, "type": "actor-def" },
        "DiaryLegend": { "start": 783931, "end": 783975, "order": 784047, "type": "&DialogString" }
      }
    }
  }
}
```

The first key is the group. A block without `parts` is itself one part.

| Block property | Meaning |
|---|---|
| `scene` | Sub-folder of the extracted file |
| `movable` | `true`: may be placed in any bank. Default `false`: the file gets `?BANK nn` and keeps its bank |
| `crossPage` | `true`: the code runs on over the end of a page into the next block (an instruction across `$xx:7FFF`/`$8000`, or a fall-through). With `pinnedLayout` it keeps its original location across the page; without it the block is packed like any other |
| `order` | Sort position |
| `base` | 2-byte pointers in the block are offsets from another origin, see [08](08-references-and-banks.md#tables-of-offsets) |
| `postProcess` | Special conversions: `Lookup`, `Label`, `Extract`. Rarely needed |
| `direct` | Value of D in the block's code, for [direct page names](#direct-page-names). Overrides `directPage` of config.json |
| `index` | WRAM address of the slot that X (and Y) holds in the block's code, for [direct page names](#direct-page-names) |
| `indexY` | The slot that Y holds, when it is another kind than X's (default: `index`) |

| Part property | Meaning |
|---|---|
| `start`, `end` | Decimal file offsets, end exclusive |
| `type` | `Code`, or a data type, see [07](07-data-structs.md) |
| `order` | Position in the extracted file, independent of the address |
| `direct`, `index`, `indexY` | As for the block; the part's value wins |

`compressed` and `upper` are properties of files, not of parts.

Constraints:

- No part and no block may cross a 32 KB page, except code that runs on over the page end (an instruction across `$xx:7FFF`/`$8000`, or a routine that falls through): keep that routine in one part and mark its block `crossPage`. Split everything else at the page border.
- On rebuild the parts of a block are written one after another. A **hole** in a block (a part that moved out) therefore shifts everything after it. Split the block at the hole.
- `movable` and `?BANK` exist in core. Do not ask for a feature that pins or frees a bank.

## Direct page names

A one-byte operand is named after the mnemonic at its WRAM address once core knows that address. It is opt-in: set `"directPage": 0` in config.json (the D most of the game's code runs with), or `direct` on a block or part. Without either, direct page operands stay numbers.

- **Plain operands** (`$nn`, `($nn)`, `[$nn]`, `($nn), Y`, `[$nn], Y`) are named after the mnemonic at D + nn.
- **Indexed operands** (`$nn, X`, `$nn, Y`, `($nn, X)`) are named only in blocks with `index`: X holds a slot, so the name is the mnemonic at D + index + the offset of X in the slot + nn. Name the fields of one slot in mnemonics.json at that slot's own address (Brain Lord: objects at `$0F00`, menus at `$0480`, the player at `$0880`; IoG: actors from `$1000`), and give each block the slot its code works on. In a block where X is a counter or a table index, leave `index` out.
- **D is followed through the code**: every routine starts with the value set for its part. Core keeps the constants in A, X and Y (immediate loads, transfers, `TDC`) and the stack with the width of each push, so `TCD` and `PLD` give D its new value: `LDA #imm`, `TCD`; `LDX #imm`, `PHX`, `PLD`; `PEA`, `PLD`; `PHD` … `PLD`. When the value is not known, D is unknown, and the operands keep their numbers until it is known again.
- **X and Y are followed too**: a load of an unknown value (`LDX $1C`) is the base of a slot, `INX`/`DEX`/`INY`/`DEY` move the offset, and `PLX`/`PLY` give back what was pushed. A register with a constant (`LDX #$0300`) gives the exact address, with or without `index`.
- **Where the state ends**: after a `JSR` or `JSL`, A and the values in X and Y are unknown, but X and Y keep the slot they point at, so indexed operands after the call are still named. A branch back inside the routine (a loop) keeps the registers its turns leave the same; one that its turns change is unknown after it, and indexed operands with it **keep their numbers** until it is loaded or pulled again. Where forward branches meet, only what is equal on all ways stays known. Code after `BRA`, `JMP` or `RTS` that no branch reaches starts like a routine.
- **Output**: `LDA $D_obj_x, X` with a define `!D_obj_x 21` at the top of the file, like the `S_` and `L_` forms. The define keeps the operand one byte, so the rebuild is the same; absolute operands below `$100` keep their two bytes. If one file would need two values for the same name (two values of D), the later operands keep their numbers.
- **Fields read with a full address** (`$0024, Y`, `$7E0060, X`: indexed absolute or long operands below `$100`) are fields of the slot in the index register too, named by the same rule and written `$F_name` (absolute) or `$FL_name` (long), with a define of the operand as encoded. Without `index` they keep their numbers; they are never named after the direct page variable at that address.
- `indexY` gives Y its own slot where X and Y hold different kinds of slot (Brain Lord: in the player's code X is the player, `$0880`, and Y another object, `$0F00`).
- Mnemonic names with an offset (`name+1`) work as for absolute names.

### Parts, names or types?

| You want to | Use |
|---|---|
| Label a routine inside a mapped range | `npm run names` |
| Correct the type of something found inside a range | `types.json` |
| Give a range its own type, block, scene or movability | A part |

Prefer few large parts. One `Code` part for a run of routines plus names is better than one part per routine.

## First code ranges

1. Read the reset vector, map the boot code, and follow it to the main loop.
2. Map the NMI and IRQ handlers, then the frame dispatch: a state variable, a table of handlers, or objects that install each other.
3. Add the executed ranges of the [code/data log](03-emulator-and-tracing.md#codedata-log) as `Code` parts, with M/X overrides at their starts. Leave the gaps `Binary` for now.
4. Extend by static tracing: branches not taken, jump tables, installed handlers. Brain Lord found another 38.5 KB this way.

**Do not start with the vectors alone typed as `Code` and everything else `Binary`.** Discovery then runs into `Binary` parts without knowing M and X. RS1 got "Unknown COP command 95" on rebuild: data had been decoded as code.

## M and X

The size of an immediate operand depends on M and X. Core follows `REP`, `SEP`, `PHP` and `PLP`, and passes the state along branches and calls. It cannot know the state where code is reached through a table, a computed jump or a stored handler address, or where two callers disagree.

`overrides.json`, at the first instruction whose state is wrong:

```json
{ "36173": { "M": 0 }, "164770": { "M": 1, "X": 1 }, "165571": { "B": 129 } }
```

| Key | Value |
|---|---|
| `M`, `X` | `1` = 8-bit, `0` = 16-bit |
| `B` | Data bank, decimal: `129` is `$81` |

Signs of a wrong state: an immediate too long or short, then nonsense instructions, a `BRK` or `COP` in ordinary code, a branch into the middle of an instruction. Go **back** to where the state was last certain and place one override there; it carries forward. An override on every bad line hides the cause.

Check in bulk rather than by eye. `check-immediates.mjs` (Brain Lord) compares every immediate with the logged state; it confirmed 89,844 instructions with 0 errors.

The `type` and `name` keys of an override are deprecated. The code still reads them, so an old entry has an effect: move it to `types.json` or the names files.

## Data bank

Absolute operands (`LDA $8123,X`) are resolved with the data bank. Core follows `PHB`, `PHK`, `PLB` and values pushed with `PHA`. Where nothing is known it uses `defaultBank` of `config.json`, or `$81`. If operands point at nonsense:

1. Find how the routine is called and which bank is set.
2. Add a `B` override at its entry.
3. For one single operand, use `labels.json`, see [08](08-references-and-banks.md#labelsjson).

LoROM behaves differently in two ways: `PHK` pushes the 32 KB bank, and `PLB` of `$00` really means bank 0, while in HiROM core reads it as `$81`.

## COP commands

Only for games that use `COP` as a script call (the Quintet games). `copdef.json`:

```json
{
  "GenHdmaSine": { "id": 0, "parts": [] },
  "JumpNextFrame": { "id": 196, "parts": ["@Code"], "halt": true }
}
```

- `parts`: the operands. Basic types and pointers only, no structs. Bank hints work (`&Code$2`).
- `halt`: code does not go on after the command.
- `conditions`: other operands depending on a byte: `{ "offset", "value", "logic", "parts" }`.
- A list whose length the operands give is a part of its own, `{ "repeat": [types], ... }`, with one of:
  - `"count"`: the number of items, a sum of numbers and `@N`, the value of part N (decimal, from 0 after the id; a `Byte` or `Word` before the list). `{ "repeat": ["&Code"], "count": "@1-@0+1" }` after two bytes reads a pointer for every index from the first byte to the second.
  - `"until"`: items up to and with the first one whose first operand matches a condition, `operand & mask === value`. The first type of the item must be `Byte` or `Word`. `{ "repeat": ["Word"], "until": [{ "mask": 32768, "value": 32768 }, { "mask": 61440, "value": 0 }] }` reads words until one has bit 15 set or its top four bits clear.

  The operands of a list print inline with the others, `COP [IfFlags] ( #$2010, #$0012, &code_009234 )`, and the rebuild writes them as the text has them. A list that cannot be read (a count below 0 or above 256, no end item within 256 items: data decoded as code) ends the command and the code there, as `halt` does.

If the COP vector points at a bare `RTI`, as in Brain Lord, the game has no COP script, and a `COP` in the output means decoded data. Such a game often has its own interpreter: map its scripts as structs, see [07](07-data-structs.md#scripts).

## Regrouping into modules

Do this late, when references are known.

1. `npm run audit` shows fan-in per block, reference pairs between files (`--matrix`) and hazards.
2. Decide the modules. Keep together what refers to each other with 2-byte references (`$&`): they must stay in one bank. Put shared routines into a shared group and scene code into its scene.
3. Write one `blocks` spec: `merge`, `move-part`, `split-part`, `rename`, `set`. Dry run, apply, gate.

`split-part` cannot see fall-through. The instruction before the cut must end the routine (`RTS`, `RTL`, `RTI`, `JMP`, `BRA`, `BRL`).

Give every byte to one block only. When several blocks share a small routine (a common `COP [Die]`, for example), do not map a copy of it into each: map it once, let the others refer to it as `&owner.label`, and leave all of them without `movable`, so they stay in the same bank. A patch can give a block its own copy and free it with [`?NOBANK`](../patch-development.md#nobank--free-a-file-from-its-bank) if it has to move.

A block may be `movable` when nothing outside reaches it with a 2-byte reference, it reaches nothing outside that way, and no code holds its bank as a plain number. `audit` lists 2-byte references to movable blocks. `JSR`, `JMP` and `COP` references that end up in another bank make the rebuild fail.

## Checks

- [ ] No unknown opcodes, no unexplained `BRK`, `COP`, `WDM`, `STP`
- [ ] Every routine ends, and none runs into data
- [ ] Immediates match the logged M/X state
- [ ] Branches land on instructions
- [ ] The rebuild reports no reference to another bank, and `allowCrossBank` names unused code only
