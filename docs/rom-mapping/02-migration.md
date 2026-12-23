# 02 Migrating an old repository

For a baserom that last worked with an older core. Finish the migration before you map anything new. The worked example is `gaia-brainlord-baserom/plans/core-migration.md`, which followed the one in `gaia-blazer-baserom/plans/core-migration.md`.

## Procedure

1. Write `plans/core-migration.md`: one row per area below, with "before", "now" and "action".
2. Work through the rows. Do not mix in mapping changes.
3. Pass the checklist at the end and record the SHA-1.

## Areas

| Area | Current form | Typical old state |
|---|---|---|
| `stringTypes.json` | `layers: [{ "map": [...] }]` | A single character map |
| `labels.json` | Record: address → string | List |
| Module in `src/index.ts` | Also `names`, `types`, `comments`, `blockNotes`, `partNotes` | Missing |
| `config.json` | Values of this ROM | Values of the project it was copied from |
| `snes/` folder | Gone. Core exports `snes.addressingModes`, `snes.vectors`, `snes.headers` | Local copy, still listed in `tsconfig.json` |
| `mnemonics.json` | RAM names only; `snes.vectors` is spread first | Register names mixed in |
| Type overrides | `types.json` | The `type` key in `overrides.json` |
| Names | `names/bankNN.json` and `src/names.ts` | One `names.json`, or the `name` key in `overrides.json` |
| Notes | `notes/{blockNotes,partNotes,comments}/bankNN.json` | None, or text in the `.asm` files |
| Line tracking | `extract:lt` | None |
| Extraction | `.extract-state.json` marker and removal of stale files | Old files stay in `extracted/` |
| `rebuildAllContent` | Returns `masterLookup`, `files`, `header`, `romData`. Print the SHA-1, write `layout.json` | Result ignored |
| CLI | `merge`, `names`, `audit`, `blocks`, `--flag` and `--key=value` | `extract` and `rebuild` only |
| Mapping tools | `@gaialabs/analysis` and `gaia.config.ts`, see [below](#moving-to-gaialabsanalysis) | None, or copies in `src/` |
| Byte-exact test | `npm test`, see [04](04-workflow-and-gates.md#byte-exact-test) | None |
| Rules | `AGENTS.md` | None, or `.cursor/rules` |
| `package.json` | Own name, the scripts of 01, no unused packages | Name and scripts of the source project |
| `parts.json`, `scenes.json`, `fixups.json` | Not read by core | Delete if nothing imports them. Look inside first, and ask if they hold unique data |
| Second region | Its own `config`, `copdef`, `mnemonics`, `fileTypes`, `groups` | Imports the first region's files, or stale copies |
| ROM path | `.env.local` | Command line |

The `name` and `type` keys of `overrides.json` are deprecated, but the code still reads them. Move them. Until you have, they can override what you write in `names` or `types`.

## Moving to @gaialabs/analysis

For a repository that has its own copies of the tools. `gaia-terranigma-baserom` is the example.

1. Record the SHA-1 and the output of `audit`, `merge -- --check` and `names -- --check`.
2. Compare the tools in `src/` with the package. Stop and tell User if the repository has a feature that the package lacks (Illusion of Gaia has its own `flags` and `export`; those stay).
3. Add the development dependency and `gaia.config.ts`, and change the four scripts, see [01](01-project-setup.md#4-packagejson-scripts). RS1's tolerant comparison is the setting `blocks.tolerantReferences`.
4. Import `extractWithSweep`, `assertExtractComplete` and `readExtractState` from `@gaialabs/core`.
5. Run the four commands again. The results must be the same.
6. Remove the old tool files and their cases in `src/index.ts`.

## If the old typing does not rebuild

This is common: the old repository may never have rebuilt. Do not repair the typing during the migration.

1. Save the old `blocks.json` under `plans/mapping/`.
2. Set the failing parts to `Binary`, and cover the whole ROM.
3. Get the baseline, then bring the typing back in the phase it belongs to.

Causes seen in Brain Lord: a part that crossed a 32 KB page, a string type that did not reproduce its bytes, pointers to strings outside every block, and data typed as `Code` ("Unknown COP command").

## Checklist

- [ ] `extract` and `extract:lt` finish, and stale files are gone
- [ ] `rebuild` finishes with 0 undefined references, and the SHA-1 is the same in plain and tagged mode
- [ ] The [baseline gate](04-workflow-and-gates.md#baseline-gate) passes. Brain Lord's migration checked only the SHA, and that baseline later turned out to be mostly zeros
- [ ] `npm test` passes, or the reason why it cannot yet is written down
- [ ] `names -- --check`, `audit`, and `merge -- --check` (needs mapped code)
- [ ] The second region also extracts and rebuilds, or its failure is written down as an open issue
- [ ] `tsc --noEmit`: error TS5097 about `.ts` import extensions is known and harmless; anything else is not
