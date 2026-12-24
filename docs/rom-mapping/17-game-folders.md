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

Edited graphics, palettes, maps and sprites are mostly game data. A game folder does not hold them, but a patch for each: an asset delta, `patches/us/fonts/gfx_fonts.bin.delta.json` for `gfx_fonts.bin`.

```json
{
  "format": 1,
  "size": 8192,
  "sha1": "SHA-1 of the finished file",
  "sources": [{ "name": "gfx_fonts.bin", "sha1": "SHA-1 of the extracted file" }],
  "ops": [{ "copy": [0, 0, 1040] }, { "add": "PEJCfkJCQgA=" }, { "fill": [0, 24] }, { "copy": [0, 1072, 7120] }]
}
```

The operations write the finished file from start to end:

| Operation | Writes |
|---|---|
| `copy: [source, offset, length]` | A range of an extracted file, by its index in `sources` |
| `fill: [byte, length]` | One byte, repeated |
| `add: "base64"` | New bytes |

**What is copied.** From the file it was made from (the same name up to the first dot, so `misc_fx.bin` belongs to `misc_fx.raw.bin`): every piece of 16 bytes or more, and shorter ones where it helps. From other files: only pieces that are recognizably theirs, 32 bytes or more with at least 8 different values. That finds an icon taken from another sheet. Shorter matches are coincidence: new art shares zeros and simple patterns with hundreds of files, and copying those would tie it to files it has nothing to do with. A file without any such piece has no `sources` and is stored as new.

**Assembly.** What counts is what the file holds:

- *Only sprite data* (`.sprite.asm`, and tables such as `spriteset_*.asm`): this is binary data shown as text, so its delta is about the bytes. `readSpriteAsm` turns both the edited and the extracted file into bytes, and `spriteBytesToAsm` writes the assembly again. Renamed labels, other notes, or more or fewer lines in the extract therefore change nothing. Next to the operations, the delta keeps what the author wrote: `notes` (the comment lines at the top), `bank` (the `?BANK` line) and `names` (labels by offset). Labels made from an address are made again. Comments between the data are not kept, and `npm run pack` says so.
- *Anything else*: code and tables are stored as they are, as text. There is no delta, so they do not depend on an extract at all.

```json
{ "format": 1, "sprite": true, "bank": "17", "size": 426, "sha1": "…",
  "notes": ["; Aura ability"], "names": { "0": "spriteset_aura", "6": "aura_anim_00_spark_in" },
  "sources": [{ "name": "spriteset_aura.asm", "sha1": "SHA-1 of its bytes" }],
  "ops": [{ "copy": [0, 0, 79] }, { "add": "Dg==" }, { "copy": [0, 80, 346] }] }
```

**When it is right.** `applyAssetDelta` checks the size and SHA-1 of the result and fails if they differ, so a wrong file never reaches a build. `packPatchAssets` also applies each new delta before it writes it. The unit tests do this with 3,000 random files, and check that no piece named above is stored as new.

**When a source changes.** Sources are found by SHA-1, so moving or renaming an extracted file changes nothing. If its content changes, for example because the map now ends it elsewhere, the delta cannot be applied. `unpackPatchAssets` then says which file it needs and leaves the finished files of the last build in place, to pack again.

**In a program.** An editor can do all of this without the user noticing:

- Save: `encodeAssetDelta(name, data, sources)`, with the extracted files as `sources`: `{ name, data }` each.
- Open or build: `applyAssetDelta(delta, sources)`, with the same list. It finds what it needs by SHA-1.
- Both read nothing from disk. `packPatchAssets` and `unpackPatchAssets` do the same for folders.

**What it cannot know.** Whether new bytes are the author's own: art copied from another game, or a graphic of this game that was recolored or redrawn in another format, is stored as new.

## Code

A game may declare a module for its [member types](07-data-structs.md): `"code": "types/index.mjs"`, whose default export is `(region) => memberTypes`. It is a plain ES module without imports from packages. `.mjs` marks it as one everywhere: in Node, in a browser and inside `node_modules`, where Node does not run TypeScript.

Loading runs the code, so `loadGameFolder` asks for `allowCode: true`. The scripts of `gaia-games` and the mapping tools pass it: they work on the user's own checkout. A program that opens game folders from others, such as an editor, should ask its user first.

## Errors

The loader refuses an unknown format, a `minCore` above its own version, an unknown region or file name, regions that extend each other in a circle, and an address that two names files or two notes files share.
