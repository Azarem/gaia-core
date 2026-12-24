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
| `upper` | HiROM: `true` places the file only in upper halves of banks (`$8000`-`$FFFF`), `false` only in lower halves. Unset: either |
| `crossPage` | May cross a 32 KB page **at its original place**. Only with `pinnedLayout`, and only while its size is unchanged. Without `pinnedLayout` it is packed like any other file (see below) |
| `split` | HiROM: the data uses one half of a bank and goes on in the same half of the next (`$C4:FFFF` → `$C5:8000`). The extracted file is joined |
| `chain` | Files with the same chain name are placed back to back in files.json order, as a loader that walks records one after another reads them, see below |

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

Use `true` for mapping and for the [byte-exact test](04-workflow-and-gates.md#byte-exact-test), which sets it in memory. Without it nothing keeps its original location. A `split` file may fill the room left at the end of a page and run on into the same half of the next bank. A `crossPage` file or block is packed like any other: one that fits in a page goes into a page, and one larger than a page (HiROM) is placed whole inside one bank, at the first free place there, since a DMA source or a bank-relative read does not leave its bank. A block may group parts from different places in the ROM: with `pinnedLayout` it is placed as one piece per run of adjacent parts, each at its original place (the pieces after the first are named `<block>@<location>` in the layout). A run is found again by the label of its first part, so a block whose first-part label was renamed in the assembly but not in `blocks.json` stays whole and moves. Without `pinnedLayout` the block is one file, as it is written. A chain is placed first: with `pinnedLayout` at its original location, otherwise from the start of the page it was in (upward, then downward) in the half of a bank it keeps to. With `pinnedLayout`, no file larger than what fits in a page can move. "Unable to match N files" means that no page has room for the listed files.

There is no flag that keeps a file at its place in a free layout, and a file that seems to need one is a sign that something is not mapped yet. The game reaches every piece of data through a number in its code or in its tables, and each of those can be written as a reference that follows the data when it moves:

- An address loaded a byte at a time (a DMA source set with two `LDA #` / `STA`): `#$<label` and `#$>label` (low and high byte) with `#$^label` (bank) ([08](08-references-and-banks.md)).
- A pointer into the middle of a file (`@file+7000`): the data at that offset is often a file of its own that starts there. Split the file at the pointer.
- A read that runs on past the end of a file into the next one: check what the reader actually uses. Usually it copies a fixed size and the rest is never shown or read (a room loader that always sends 8 KB of tiles when the set has 4 KB). If the whole read is used, the two pieces are one file.
- A read that wraps around in its bank (a DMA source does not leave its bank): the same check. A real wrap is a file that must sit at the end of a bank, which no label can express; so far none has turned out to be used.

Keeping such a file in place only hides the missing reference: the free layout then works by accident, until the neighbouring file changes size.

Declare the filler at the end of banks as what it is, as files of a `pinnedOnly` type if the normal rebuild is not pinned (Soul Blazer: `filler_*`, type `Filler`). For space you want to use, leave it out of the blocks, and note that it then counts as unmapped.

## Chains: records a loader walks

Some loaders find a record by walking the ones before it: the Quintet sound effect lists of Soul Blazer and Robotrek are a 2-byte size and the data, one after another. Give each record a files.json entry with the same `chain`:

```json
"sfx00": { "start": 589824, "end": 589871, "type": "Sound", "chain": "sfx", "upper": false },
"sfx01": { "start": 589871, "end": 589909, "type": "Sound", "chain": "sfx", "upper": false }
```

The rebuild places the files back to back in files.json order. A file of a project that files.json does not list joins the chain whose entries share its folder (`<group>/<scene>`, such as `sfx/`), after the listed ones and by name, so `sfx/sfx34.sfx` becomes the next record the loader reaches. In HiROM the chain keeps to the half of a bank set by `upper` (unset: the half it was in) and goes on in the same half of the next bank; a record across that end is written `split`. In LoROM it runs straight on. The loader takes the chain's start from the label of its first file: make its immediates labels in labels.json (`LDX #$&sfx00` / `LDA #$^sfx00`).

## Tables of offsets and sizes

Data that the game finds through a table of offsets is asm: the table is a blocks.json part with a struct, and the offsets and sizes are [module member types](08-references-and-banks.md#module-member-types) that the baserom supplies, written `!label`. The rebuild writes them for wherever the files and the table go. Brain Lord's sound tables are the model (`sound_tables.asm`):

```
sound_sample_table [
  sample_entry < !sample_00, !sample_00, #$0000 >   ;00
```

Its `SoundOffset32` is a big-endian offset from the start of the table, counted over upper halves; `SoundSize` the size of the file the offset before it names. The sound files have `upper: true` and `split`.

## Sound

- **Quintet list:** sizes and data one after another: one files.json entry per record, type with `header: -2`, and a `chain` (see above). Illusion of Gaia's baserom reads them through a table of pointers instead (`SFXTable.patch.asm`), so its records are plain files.
- **Other engines:** read the upload code. Separate driver, sample directory, samples (BRR: 9 bytes per block), sequences and instrument data. Give each a file type.
- Pointers may be linear, not SNES addresses. RS1 subtracts `$28000` to get the file offset.

## Names

`gfx_`, `set_`, `map_`, `pal_`, `spm_`, `bgm_`, `sfx_` plus the place or object. Until it is known, use the offset: `gfx_092400`. Suffixes in use: `_sprites`, `_effect` (second layer), `_alt`, `_interior`.

## Checks

- [ ] SHA-1 unchanged after the move
- [ ] Sizes fit the format, and a picture of the tiles looks right with the right palette
- [ ] The blocks that lost a part have no hole
- [ ] Every file is used by a scene or listed as unused
