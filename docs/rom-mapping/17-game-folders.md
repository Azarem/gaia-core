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
| Taken over, entry by entry; an own entry replaces the whole entry | `config`, `structs`, `stringTypes`, `fileTypes`, `groups`, `mnemonics`, `copdef` |
| Never taken over: they depend on the addresses or labels of one ROM | `blocks`, `files`, `names`, `labels`, `overrides`, `rewrites`, `types`, `transforms`, `byteExact`, `aliases`, notes, patches |
| Never taken over from `config` | Vectors (`native…`, `emulation…`, `vector…`), `entryPoints`, `allowCrossBank` |

`"own": ["copdef"]` in `game.json` turns taking over off for a file.

## Code

A game may declare a module for its [member types](07-data-structs.md): `"code": "types/index.mjs"`, whose default export is `(region) => memberTypes`. Loading runs it, so `loadGameFolder` refuses such a game unless the caller passes `allowCode: true`. It has to be `.mjs`: Node does not run TypeScript inside `node_modules`.

## Errors

The loader refuses an unknown format, a `minCore` above its own version, an unknown region or file name, regions that extend each other in a circle, and an address that two names files or two notes files share.
