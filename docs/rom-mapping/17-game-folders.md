# 17 Game folders

A game folder holds a game as data. It needs no `src/index.ts`: `loadGameFolder` reads it. The `gaia-games` repository keeps one per game in `games/<id>/`; its README describes every file, and `schema/v1/` has the JSON schemas. **Format version 1 is a draft.** The older baserom repositories keep working as they are.

```ts
import { DbRootUtils, gameWorkspace, loadGameFolder, testByteExact } from '@gaialabs/core';

const game = await loadGameFolder('games/terranigma', 'eu');
const root = DbRootUtils.fromGameModule(game.module);
const { extractedDir, romVariable } = gameWorkspace(game.folder, game.region);
```

| Result of `loadGameFolder` | Holds |
|---|---|
| `manifest` | `game.json` |
| `module` | The `DbGameRomModule` of the region, as `src/index.ts` builds it in a baserom |
| `byteExact` | `mapping` for `testByteExact`, from `regions/<region>/byteExact.json`; undefined without that file. An empty object is not the same as no file, see [04](04-workflow-and-gates.md#byte-exact-test) |
| `patchesDir` | `patches/<region>`, undefined when there is none |
| `aliases` | `aliases.json`: version → old name → new name |

`gameModuleFromFiles(files, region)` does the same from parsed JSON files by path, without a disk (for a browser).

## What a region takes from the one it extends

| | Files |
|---|---|
| Taken over, entry by entry; an own entry replaces the whole entry | `config`, `structs`, `stringTypes`, `fileTypes`, `groups`, `mnemonics`, `copdef`, and the notes in `blockNotes` and `partNotes` |
| Never taken over: they depend on the addresses or labels of one ROM | `blocks`, `files`, `names`, `labels`, `overrides`, `rewrites`, `types`, `transforms`, `byteExact`, `aliases`, `comments`, patches |
| Never taken over from the notes | Those on a name made from an address, such as `code_0080DF`: in the other ROM it is something else |
| Never taken over from `config` | Vectors (`native…`, `emulation…`, `vector…`), `entryPoints`, `allowCrossBank` |

`"own": ["copdef"]` in `game.json` turns taking over off for a file.

## Graphics in patches

Edited graphics, palettes, maps and sprites are mostly game data. A game folder holds them as asset deltas (`patches/us/fonts/gfx_fonts.bin.delta.json`): ranges to copy from the files the user extracted from their own ROM, runs of one byte, and the bytes that are in none of them. The extracted files are found by SHA-1, so renaming one does not break a delta.

- `encodeAssetDelta(name, data, sources)` and `applyAssetDelta(delta, find)` handle one file and read nothing from disk. An editor encodes on save and applies before a build.
- `packPatchAssets` and `unpackPatchAssets` do the same for folders.

A copy from any extracted file has at least 16 bytes, so shorter pieces that happen to match stay in the delta. The delta does not know who made the new bytes: art copied from another game is stored as new.

## Code

A game may declare a module for its [member types](07-data-structs.md): `"code": "types/index.mjs"`, whose default export is `(region) => memberTypes`. It is a plain ES module without imports from packages. `.mjs` marks it as one everywhere: in Node, in a browser and inside `node_modules`, where Node does not run TypeScript.

Loading runs the code, so `loadGameFolder` asks for `allowCode: true`. The scripts of `gaia-games` and the mapping tools pass it: they work on the user's own checkout. A program that opens game folders from others, such as an editor, should ask its user first.

## Errors

The loader refuses an unknown format, a `minCore` above its own version, an unknown region or file name, regions that extend each other in a circle, and an address that two names files or two notes files share.
