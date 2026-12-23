# 10 Files, graphics, audio

An asset that is edited with its own tool belongs in `files.json`, not in a block: graphics, tile sets, tile maps, palettes, sound. Keep as blocks what refers to labels, unless the file type has a `struct`.

Move each asset out of the `Binary` blocks as soon as its format is known. The `to-file` operation of `blocks` does this and keeps the rebuild identical.

## files.json

```json
{
  "south_cape": {
    "": { "gfx_southcape_interior": { "start": 79258, "end": 86030, "type": "Bitmap" } },
    "south_cape": { "map_sc01": { "start": 1643128, "end": 1644699, "type": "Tilemap" } }
  }
}
```

Levels: group, scene (`""` for the whole group), name. The result is `extracted/<group>/<scene>/<name>.<extension>`.

| Property | Meaning |
|---|---|
| `start`, `end`, `type` | Required. The type is a key of `fileTypes.json` |
| `compressed`, `compression` | Override the type, see [11](11-compression.md) |
| `struct`, `base` | Override the type |
| `upper` | Data for the upper half of a bank (HiROM) |
| `crossPage` | May cross a 32 KB page **at its original place**. Only with `pinnedLayout`, and only while its size is unchanged. Without `pinnedLayout` it is packed like any other file (see below) |
| `split` | HiROM: the data uses one half of a bank and goes on in the same half of the next (`$C4:FFFF` → `$C5:8000`). The extracted file is joined |
| `package` | Files that stay together in order, see below |
| `offsetTable` | This file of a package holds offsets to the others |

## fileTypes.json

| Property | Meaning |
|---|---|
| `extension` | Must be unique: the rebuild finds the type by it |
| `type` | Internal kind: `Bitmap`, `Tilemap`, `Tileset`, `Palette`, `Spritemap`, `Music`, `Sound`, `Binary`, … |
| `compressed`, `compression` | Default for the type |
| `header` | Bytes in front of the packed data that are kept as they are (`2` for the size of a Quintet tile map). `-2`: a 2-byte size word stands in front of the data, as in the Quintet sound list |
| `struct` | Extracts as assembly with this struct, for example sprite sets |
| `base` | Tile base of sprite sets, in bytes |
| `pinnedOnly` | Files of this type are rebuilt only with `pinnedLayout` and left out otherwise. For filler that keeps unused space at its original place, so that the files after it stay where they are |
| `isBlock`, `isPatch` | The types for blocks and patches |

Make a type per format, not per game area. A name such as `RoomMap` (`.rmap`) or `Metatiles` (`.mtl`) says more than `Binary`. The rebuild matches files by name and extension, so changing an extension needs a new extraction.

## Finding assets

- **DMA.** Look for writes to `$43x2`–`$43x4` (source) and `$43x5` (size). `$43x1` tells the target: `$18` VRAM, `$22` palette, `$04` sprites. In Mesen, `get_dma_state` during a load shows it directly.
- **Source in RAM** means the data was unpacked or assembled first. Follow the writer: it may be a decompressor, see [11](11-compression.md).
- **The scene loader** names most assets, with their sizes. Type its tables first and take the file list from them.
- **Raw data** shows as repeating 16- or 32-byte patterns (tiles), or words below `$8000` (palette). High entropy suggests packed data or samples.
- **Gaps** between known files are the next candidates.

Take the end from the loader's size or from the format, not from the start of the next asset. Bytes between are separate data: RS1 had extra bytes behind a world map, split off with `file-tail`.

| Format | Size check |
|---|---|
| 2bpp, 4bpp, 8bpp tiles | Multiple of 16, 32, 64 |
| Palette | 2 bytes per colour, 32 per row of 16 |
| Tile map | 2 bytes per entry, 2,048 for 32 × 32 |

Palette files keep their ROM size. Older cores padded them to 512 bytes.

## Layout on rebuild

| `pinnedLayout` | Effect |
|---|---|
| Absent | The packer fills 32 KB pages as it likes, assembly first, then by size |
| `true` | Everything that keeps its size keeps its place. What changed is packed into the free space |

Use `true` for mapping and for the [byte-exact test](04-workflow-and-gates.md#byte-exact-test), which sets it in memory. Without it, only a `split` file of a package that is larger than a page keeps its original location, and every other file of a package is placed on its own (see packages below). A `crossPage` file or block is packed like any other: one that fits in a page goes into a page, and one larger than a page (HiROM) is placed whole inside one bank, at the first free place there, since a DMA source or a bank-relative read does not leave its bank. A block may group parts from different places in the ROM: with `pinnedLayout` it is placed as one piece per run of adjacent parts, each at its original place (the pieces after the first are named `<block>@<location>` in the layout). A run is found again by the label of its first part, so a block whose first-part label was renamed in the assembly but not in `blocks.json` stays whole and moves. Without `pinnedLayout` the block is one file, as it is written. Packed sound (`sfxType`/`sfxPack` `Sequential` or `Striped`) is laid out again from `sfxLocation` in id order, as extraction reads it, so unchanged sound keeps its place. With `pinnedLayout`, no file larger than what fits in a page can move. "Unable to match N files" means that no page has room for the listed files.

There is no flag that keeps a file at its place in a free layout, and a file that seems to need one is a sign that something is not mapped yet. The game reaches every piece of data through a number in its code or in its tables, and each of those can be written as a reference that follows the data when it moves:

- An address loaded a byte at a time (a DMA source set with two `LDA #` / `STA`): `#$<label` and `#$>label` (low and high byte) with `#$^label` (bank) ([08](08-references-and-banks.md)).
- A pointer into the middle of a file (`@file+7000`): the data at that offset is often a file of its own that starts there. Split the file at the pointer.
- A read that runs on past the end of a file into the next one: check what the reader actually uses. Usually it copies a fixed size and the rest is never shown or read (a room loader that always sends 8 KB of tiles when the set has 4 KB). If the whole read is used, the two pieces are one file.
- A read that wraps around in its bank (a DMA source does not leave its bank): the same check. A real wrap is a file that must sit at the end of a bank, which no label can express; so far none has turned out to be used.

Keeping such a file in place only hides the missing reference: the free layout then works by accident, until the neighbouring file changes size.

Declare the filler at the end of banks as what it is, as files of a `pinnedOnly` type if the normal rebuild is not pinned (Soul Blazer: `filler_*`, type `Filler`). For space you want to use, leave it out of the blocks, and note that it then counts as unmapped.

## Packages: files with offset tables

For data that the game finds through a table of offsets, such as the whole sound data of Brain Lord:

```json
"song_table": { "start": 447414, "end": 447672, "type": "SoundData", "package": "sound", "split": true,
                "offsetTable": { "start": 2, "count": 32, "stride": 8, "size": 6, "bigEndian": true } },
"song_00": { "start": 447672, "end": 450956, "type": "Song", "package": "sound", "split": true }
```

| `offsetTable` | Meaning |
|---|---|
| `start` | Position of the first entry in the file, default 0 |
| `count`, `stride` | Entries, and bytes from one to the next. An entry starts with a 32-bit offset from the start of the table's file, counted within one half of each bank |
| `size` | Position in the entry of the 16-bit file size |
| `bigEndian` | Byte order |

Needs HiROM, uncompressed files, and all files in the same half of their banks. With `pinnedLayout` the package stays in order: after a file whose size changed, the next ones follow at even addresses. Without it, each file goes wherever there is room in that half of a bank (a `split` file that fits in a page then simply does not run on into the next bank), and only a `split` file larger than a page keeps its place; this needs a loader that finds every file through the table (Brain Lord: yes; a loader that reads the files one after another: no). An offset may then be negative. In both cases the table is recalculated. You can replace files but not add any, and other values inside (loop points) are not recalculated. Leave `split` out for data the game reads without a bank change.

## Sound

- **Quintet list:** sizes and data one after another. Set `sfxLocation`, `sfxCount`, `sfxType` (`Sequential` or `Striped`) and `sfxPack` in `config.json`. Do not set them for other games.
- **Other engines:** read the upload code. Separate driver, sample directory, samples (BRR: 9 bytes per block), sequences and instrument data. Give each a file type.
- Pointers may be linear, not SNES addresses. RS1 subtracts `$28000` to get the file offset.

## Names

`gfx_`, `set_`, `map_`, `pal_`, `spm_`, `bgm_`, `sfx_` plus the place or object. Until it is known, use the offset: `gfx_092400`. Suffixes in use: `_sprites`, `_effect` (second layer), `_alt`, `_interior`.

## Checks

- [ ] SHA-1 unchanged after the move
- [ ] Sizes fit the format, and a picture of the tiles looks right with the right palette
- [ ] The blocks that lost a part have no hole
- [ ] Every file is used by a scene or listed as unused
