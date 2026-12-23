# 04 Workflow and gates

## Order of work

| # | Phase | Result | Page |
|---|---|---|---|
| 0 | Setup or migration | Repository runs | 01, 02 |
| 1 | Baseline: everything `Binary` | Recorded SHA-1, ROM boots | 04 |
| 2 | Research and scene list | `docs/walkthrough/`, `groups.json` | 05 |
| 3 | Boot, main loop, code/data log, warp sweep | Code ranges | 03, 06 |
| 4 | Text | String types, readable text | 09 |
| 5 | Compression and assets | `files.json` | 10, 11 |
| 6 | Scene loader and its tables | Structs, scene assignments | 05, 07 |
| 7 | Remaining data and scripts | No `Binary` left | 07 |
| 8 | Bank numbers and split pointers | `labels.json`, `rewrites.json` | 08 |
| 9 | Regroup into modules, movable blocks | Final block structure | 06 |
| 10 | Names, notes, docs | | 14 |
| 11 | Second region | | below |

Research comes early on purpose. Brain Lord added it late and then had to rename and regroup. The game's own text (4) is the best source of names, so do it before naming scenes.

Keep an action plan in `plans/mapping/mapping-action-plan.md`: check boxes, evidence, SHA-1 per phase, a progress log with dates, and open questions with ids.

## One step

1. Write the change: a spec for `blocks`, `names` or `merge`, or an edit of another database file.
2. Dry run, if the tool has one. Read the report.
3. Apply.
4. Run the standard gate.
5. Record result and SHA-1 in the plan.

Make one kind of change per step. When the SHA-1 changes, you then know why.

## Standard gate

```powershell
npm run extract:lt
```
```powershell
npm run rebuild
```
```powershell
npm run names -- --check
```
```powershell
npm run merge -- --check
```

Run the first two in this order. The last two only read and can run at the same time. The step passes when all four succeed without new warnings **and** the SHA-1 is as expected. Extract and rebuild take only seconds (about 5 for Brain Lord, 7 for RS1), so run them after every change.

Run `npm test` as well at the end of a phase, and after any change of types, strings, files or layout.

## Byte-exact test

**Every ROM has a test mode that rebuilds it byte for byte.** It exists for automated tests: it shows that the database describes the ROM completely and that a core change broke nothing. It is separate from the normal rebuild, which may place things freely and applies patches. Core has it as `testByteExact` (1.0.14 or later); `testPinned` in the `src/index.ts` of each repository calls it, and `npm test` runs that:

```ts
const { passed } = await testByteExact(db, { romPath: process.env.ROM_PATH, extractedPath: './extracted' });
```

It does this:

1. Load the database and set `pinnedLayout = true` in memory. `config.json` keeps the value the normal rebuild needs.
2. Rebuild `extracted/` **alone** (with exact asm where `mapping` is set, see below), without `baserom/` patches and modules, to a file of its own (`rebuilt/pinned-test.smc`).
3. Compare its SHA-1 with that of the original ROM. Print both, and exit with 1 when they differ.

A second region gets its own test, `npm run test-jp`. Extraction writes the packed files (`.packed`) and the filler (`.fill`) next to the unpacked ones, and the test rebuilds from the packed ones: set `keepPacked: true`. The files are ignored by git. If an older extract lacks them, the test says so and names the command to run.

**Do not make `extracted/` worse to pass the test.** What makes the asm readable can make exact bytes impossible: expanded dictionary words, transforms, `postProcess`, bytes shared by two blocks. For such a ROM (Illusion of Gaia, Robotrek) pass `mapping`: `testByteExact` then takes only the other files from `extracted/` and reads the asm from the ROM again, in memory, without those steps (`byteExactModule`). `mapping` holds the exceptions of the ROM, `{}` for none: header values, rewrites to leave out, and the few ranges that are kept as bytes (`rawRanges`). See `BYTE_EXACT_US` in `src/index.ts` of the Illusion of Gaia and Robotrek repositories. Keep that list short and give a reason for each entry: raw ranges come back unchanged whatever the mapping says, so the test proves nothing about them.

If the test fails, these are the usual causes:

| Cause | Remedy |
|---|---|
| Packed files are stored unpacked, or our packer gives other bytes | `uncompress: false` and `keepPacked: true`, see [11](11-compression.md#setting-it). Both must also be set **when the tree is extracted**, otherwise there are no `.packed` files |
| Unused space is not mapped, so moved files fill it | Filler files of a `pinnedOnly` type, see [10](10-files-graphics-audio.md#filetypesjson) |
| A text comes back with another size | `dictionaryOrder`, `dictionaryWordStart`, raw strings, see [09](09-strings.md#dictionaries) |
| Bank mirrors or header fields | [08](08-references-and-banks.md#bank-mirrors), [12](12-header-and-checksum.md) |

A new project passes from its all-`Binary` baseline on, so add the test there and keep it passing.

State on 2026-12-22 with core 1.0.14, measured with the steps above:

| ROM | Byte-exact | Command |
|---|---|---|
| Soul Blazer US | Yes | `npm test` |
| Brain Lord US, JP | Yes | `npm test`, `npm run test-jp` |
| Romancing SaGa JP | Yes | `npm test` |
| Terranigma EU, JP | Yes | `npm test`, `npm run test-jp` |
| Illusion of Gaia US | Yes | `npm run test:rom`; `npm test` runs the tests of the tools |
| Robotrek US | Yes | `npm test` |

`pinnedLayout` in `config.json`: off for Soul Blazer, Illusion of Gaia, Robotrek and Terranigma, which are pinned only in the test. Brain Lord needs it for its `package` files, and Romancing SaGa does not fit without it (`frozen_lake_01_map`).

The JP tests of Illusion of Gaia and Robotrek fail because those mappings are not finished. Illusion of Gaia (`test:rom-jp`) does not extract: six palettes in `db-jp/files.json` end before they start. Robotrek (`test-jp`) finds no room for `unk36_list_0FD000` and `tilemap_157F4D`; ten blocks come back with another size. Soul Blazer JP has no test: its ROM is not set up.

## Baseline gate

A stable SHA-1 proves only that the same input gives the same output. It says nothing about whether the output is a working ROM. A baseline needs all of these:

1. **Coverage.** Every byte is in a part, a file or the header. Brain Lord's `scripts/analysis/coverage.mjs` counts it. The unmapped total must be 0, or explained.
2. **Size** equals the size of the original.
3. **Vectors** of the rebuilt ROM are the values the header script printed. None is 0 that was not 0.
4. **Boot test** in Mesen, see [03](03-emulator-and-tracing.md#boot-test).
5. **SHA-1** is the same after a second extract and rebuild, and in plain and tagged mode.

Brain Lord's first baseline (`e81c5e5c…`) passed on SHA alone and had two separate faults: most of the ROM was not in any block and was therefore filled with zeros, and the vector labels in `config.json` did not exist, so all vectors were 0. The second fault survived even after coverage was complete, until someone checked the vectors.

## Which comparison is allowed

| Comparison | Allowed |
|---|---|
| Rebuild with an earlier rebuild, whole file or byte by byte | Yes. This is the main gate |
| The pinned test build with the original | Yes, in `npm test` only |
| Rebuild with the all-`Binary` rebuild | Yes. Use `compare-rebuilds.mjs` (Brain Lord) to class the differences |
| Bytes or locations of the original with the normal rebuild | No. See `.cursor/rules/no-rom-comparison.mdc` |
| Bytes of the original with a decoder under test, for example compress(expand(x)) = x | Yes. This does not involve a rebuilt ROM |

An original and its rebuild may differ for good reasons (checksum, bank mirrors, packing), and chasing those differences wastes time. If the SHA-1 of a rebuild happens to equal that of the original, note it: RS1 (`6ab826e7…`), Brain Lord (US `1398a08d…`, JP `fa656abd…`) and Terranigma reach this. It is not required of the normal rebuild, only of the [byte-exact test](#byte-exact-test).

## SHA-stable, and when that ends

As long as the layout is pinned and nothing changes size, **every** mapping change must keep the SHA-1: types, structs, strings, codecs, names, notes and scenes. A change that alters it does not reproduce the bytes, and is wrong.

Expected exceptions: header fields, a core change (see [13](13-core-changes-and-regression.md)), and placement. Write down the reason and the new SHA-1.

When you make blocks movable or change their sizes, the packer may reorder the ROM. From then on the gate is:

- the text of every label is unchanged (`blocks` checks this),
- 0 undefined references, a closed `?INCLUDE` set, and 2-byte references still inside one bank,
- the same recorded input on the old and new build gives the same screens (`compare_runs`).

## Second region

Port from the finished region; do not map it again. Brain Lord matches code by instruction patterns (`jp-crosswalk.mjs`, `port-to-jp.mjs`) and generates the `jp/` files. Share what is equal (structs, RAM names, file types, groups) by spreading the first region's objects, and give each region its own baseline gate. Record the differences in one page.

## Final checklist

- [ ] Coverage complete, no `Binary` part left without a reason
- [ ] `npm test` passes: byte-exact
- [ ] 0 undefined references, no unknown opcodes, no stray `BRK`/`COP`/`WDM`/`STP`
- [ ] M/X and data bank correct at entry points reached through tables
- [ ] Bank numbers in code are references
- [ ] Every compressed class identified, round trip proven
- [ ] Every scene in `groups.json` has an id, and blocks and files are assigned to scenes
- [ ] ROM boots; main areas, menus, battle, saving and sound spot-checked
- [ ] Main labels named, every file has a header note
- [ ] Open questions listed
