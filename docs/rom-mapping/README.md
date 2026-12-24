# ROM mapping guide

How to take a SNES ROM from nothing to a baserom repository: a database that `@gaialabs/core` uses to extract the ROM to readable assembly and files, and to rebuild it. Written for agents. It covers setup, the order of work, the database formats, and the mistakes earlier projects made.

The guide was checked against the core source at version 1.0.14 (2026-12-22). Where it and the code disagree, the code is right: fix the guide.

## Rules that are not negotiable

1. **User commits, agents do not.** No `commit`, `push`, `tag`, `merge`, `rebase`, `reset` or `revert`. `status`, `diff`, `log` and `add` are fine. End a phase with a suggested commit message.
2. **Change notes, comments, names and block structure only with** `merge`, `names` and `blocks`, the commands of `@gaialabs/analysis`. If a command lacks a feature, stop and describe it to User: the tools live in the `gaia-analysis` repository. See [14](14-naming-notes-docs.md).
3. **Node only, no Python.** Analysis scripts live in `scripts/analysis/` and do not write the database. Generators live in `scripts/import/` and write specs.
4. **Do not compare the bytes or locations of the original ROM with the rebuilt ROM.** Compare rebuilds with rebuilds, and take rebuilt locations from `rebuilt/layout.json`. The one exception is the byte-exact test, `npm test`. See [04](04-workflow-and-gates.md#byte-exact-test).
5. **Never loosen a check to make a step pass.** A failing check is a finding.
6. **Do not change gaia-core without User's explicit yes.** Look for an existing feature first. See [13](13-core-changes-and-regression.md).
7. **Never invent game facts.** Use the game's own text, the manual or a cited source. Otherwise use a neutral numbered name and record an open question.
8. **No `Binary` left in blocks at the end.** Every range becomes a file, code, an array or a struct, or is listed with a reason. See [07](07-data-structs.md).
9. **Do not ask User to play the game or send saves.** Use the emulator tools and a warp. See [03](03-emulator-and-tracing.md).
10. **Every ROM has a test mode** that rebuilds it byte-exact, for automated tests only. See [04](04-workflow-and-gates.md#byte-exact-test).

## Reading order

New project: 01, 03, 04, 05, then the topic pages as you reach them. Old repository: start with 02. Everyone: read [15](15-pitfalls.md) before the first change.

| Page | Read it when |
|---|---|
| [01 Project setup](01-project-setup.md) | You create a repository |
| [02 Migration](02-migration.md) | You bring an old repository to the current core |
| [03 Emulator and tracing](03-emulator-and-tracing.md) | You need runtime evidence: boot test, code/data log, warps |
| [04 Workflow and gates](04-workflow-and-gates.md) | Always: order of phases and what "done" means |
| [05 Research and walkthrough](05-research-and-walkthrough.md) | Early, before you name anything |
| [06 Code](06-code.md) | You map code: blocks, parts, M/X and data bank |
| [07 Data and structs](07-data-structs.md) | You type tables, records, lists and scripts |
| [08 References and banks](08-references-and-banks.md) | A pointer or bank number must follow its target |
| [09 Strings](09-strings.md) | You map text |
| [10 Files, graphics, audio](10-files-graphics-audio.md) | You move assets to `files.json` |
| [11 Compression](11-compression.md) | You look for packed data |
| [12 Header and checksum](12-header-and-checksum.md) | You fill `config.json` or the ROM does not boot |
| [13 Core changes and regression](13-core-changes-and-regression.md) | You think gaia-core needs a change |
| [14 Naming, notes, docs](14-naming-notes-docs.md) | You name or document anything |
| [15 Pitfalls](15-pitfalls.md) | Before you start, and when something looks odd |
| [16 Quintet reference](16-quintet-reference.md) | The game is Soul Blazer, Illusion of Gaia or Robotrek |
| [17 Game folders](17-game-folders.md) | The game is a folder with `game.json` in `gaia-games`, not a repository of its own |

## The database

A baserom keeps its database in `us/` or `jp/` (Illusion of Gaia: `db-us/`, `db-jp/`). `src/index.ts` loads the files into a `DbGameRomModule`.

| File | Holds | Page |
|---|---|---|
| `config.json` | Header values, vectors, layout and compression options | 12 |
| `blocks.json` | Code and data blocks and their parts | 06 |
| `files.json`, `fileTypes.json` | Assets and their types | 10 |
| `names/bankNN.json` | Address → label (one `names.json` also works) | 14 |
| `types.json` | Types of locations that have no part of their own | 07 |
| `overrides.json` | M, X and data bank at an address | 06 |
| `structs.json` | Record layouts | 07 |
| `stringTypes.json` | Text encodings | 09 |
| `labels.json` | How to read one operand as a reference | 08 |
| `rewrites.json` | Pointers written as another label plus an offset | 08 |
| `copdef.json` | Operands of `COP` commands | 06 |
| `mnemonics.json` | Names of RAM addresses | 14 |
| `groups.json` | Groups and scenes | 05 |
| `transforms.json` | Text replacements after extraction (last resort; game changes belong in patches) | 08 |

`scenes.json` and `fixups.json` are not part of the module: core does not read them.

## Glossary

| Term | Meaning |
|---|---|
| File offset | Position in the ROM file. All database keys and `start`/`end` are **decimal** file offsets; `end` is exclusive |
| SNES address | Bank and address as the CPU sees them, `$C2:8000` |
| Page | 32 KB (`0x8000`) of the file. A LoROM bank is one page, a HiROM bank two |
| Notes bank | `floor(offset / 65536)`, the NN of `bankNN.json`. It is the SNES bank number only in HiROM |
| Block | One extracted `.asm` file |
| Part | One labelled range of a block, with a type |
| File | An asset listed in `files.json` |
| Auto label | A generated name such as `code_00F700`; the digits are the file offset in hex |
| Pinned layout | `pinnedLayout: true`: whatever keeps its size keeps its place |
| Movable | A block that may be placed in any bank |
| SHA-stable | The rebuilt ROM has the same SHA-1 as before the change |
| CDL | Code/data log: the emulator's record of which bytes ran or were read |
| Warp | Making the game load a scene by writing its request variables |

### Offset and address

| Mapping | File offset of `bank:addr` |
|---|---|
| LoROM | `(bank & $7F) × $8000 + (addr − $8000)`, for `addr` ≥ `$8000` |
| HiROM, `$C0`–`$FF` | `(bank − $C0) × $10000 + addr` |
| HiROM, `$00`–`$3F` and `$80`–`$BF` | `(bank & $3F) × $10000 + addr`, for `addr` ≥ `$8000` |

ExHiROM is only partly supported: the address conversion in core still has a TODO.

## Related documents

- `node_modules/@gaialabs/analysis/AGENTS.md` (repository `gaia-analysis`): commands, rules and spec formats of the mapping tools. For the tools it wins over this guide
- [notes-and-comments.md](../notes-and-comments.md): background and details of `merge`, `names`, `blocks` and `audit`
- [patch-development.md](../patch-development.md): writing patches on a finished baserom
- gaia-knowledge, `curated/gaialabs/`: `assembler-syntax.md` (read it before any assembly work), `reference-model.md`, `code-bank-documentation.md`
- [65C816 opcodes by Bruce Clark](https://6502.org/tutorials/65c816opcodes.html)
