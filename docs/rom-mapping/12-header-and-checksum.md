# 12 Header and checksum

Core writes the cartridge header itself, from `config.json`. Never map it as a part. It lies at `0x7FC0` (LoROM) or `0xFFC0` (HiROM), with the extended header 16 bytes before it.

## config.json

| Field | Meaning |
|---|---|
| `memoryMode` | `"Lo"`, `"Hi"` or `"ExHi"` (partly supported) |
| `cpuMode` | `"Slow"` or `"Fast"`. With `memoryMode` it gives the map mode byte, and it decides the default bank mirror |
| `chipset`, `ramSize`, `countryCode`, `developerId`, `gameVersion` | Header bytes, decimal |
| `gameTitle` | Padded with spaces to 21 characters |
| `makerCode`, `gameCode` | Extended header. **Written only when `developerId` is 51** (`$33`) |
| `nativeCop`, `nativeBrk`, `nativeAbort`, `nativeNmi`, `nativeIrq` | Native mode vectors |
| `emulationCop`, `emulationAbort`, `emulationNmi`, `emulationReset`, `emulationBrk` | Emulation mode vectors |
| `vectorFFE0`, `vectorFFE2`, `vectorFFEC`, `vectorFFF0`, `vectorFFF2`, `vectorFFF6` | Reserved words, default 0 |
| `defaultBank` | Data bank where nothing else is known, default `$81` |
| `bankMirror` | `"00"`, `"40"`, `"80"` or `"C0"`, see [08](08-references-and-banks.md#bank-mirrors) |
| `pinnedLayout` | Keep places, see [10](10-files-graphics-audio.md#layout-on-rebuild) |
| `directPage` | D of the game's code, turns on direct page names, see [06](06-code.md#direct-page-names) |
| `compression`, `uncompress`, `keepPacked` | See [11](11-compression.md) |
| `sfxLocation`, `sfxCount`, `sfxType`, `sfxPack` | Quintet sound list. `sfxPack` is the order for the rebuild, default `sfxType` |
| `oddLocationBase`, `oddLocationSpan` | Deprecated. Use the module's `oddLocation`, see [08](08-references-and-banks.md#oddlocation) |
| `entryPoints` | Extra start points for code |

The ROM size byte, the complement and the checksum are calculated. Do not set them.

## Vectors

| Value | Written |
|---|---|
| Name of an existing label | Its address |
| Integer | That word. `63232` is `$F700` |
| **Name of a label that does not exist** | **0, without a message** |
| Nothing | 0 |

A typo or a renamed label therefore gives a ROM that rebuilds, has a stable SHA-1, and does not boot. After every change near a vector, read the vectors of the **rebuilt** ROM:

```powershell
node scripts/analysis/read-header.mjs rebuilt/my-game.smc
```

Use a label where the game has a handler, and an integer for unused vectors with a filler value. Brain Lord points most of them at an `RTI` at `$F700`.

## ROM size

The rebuild takes the pages it needs and rounds up to a size that emulators agree on: a power of two, or a power of two plus a smaller one of at least 1 Mbit (128 KB). 12 Mbit (8 + 4) is valid and stays 12 Mbit. The rest is filled with zeros. The size byte is the next power of two, so 12 Mbit gives the byte for 16 Mbit.

If the rebuilt ROM is smaller than the original, data at the end is not mapped.

## Checksum

It is the 16-bit sum of the image that the console sees. If the size is not a power of two, the part above the largest power of two counts as often as is needed to fill up to the same length. For 12 Mbit: the first 8 Mbit once, the last 4 Mbit twice.

Older cores summed the file once, which was wrong for Brain Lord (1.5 MB). The fix changed exactly the 4 checksum bytes of its rebuild. If a SHA-1 recorded with an old core differs from the new one, check these bytes first.

The checksum says nothing about the content. Emulators start a ROM with a wrong one, and a ROM full of zeros can have a right one.
