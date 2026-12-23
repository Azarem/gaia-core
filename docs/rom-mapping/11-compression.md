# 11 Compression

## Check every class of data

"No compression" is a claim about **every** class: tiles, tile sets, room maps, world maps, collision, text, sound, scripts. RS1 wrote it down after looking only at graphics; its 12 world maps were compressed.

1. List the classes, and the loader of each.
2. For each, compare what is read from ROM with what lands in VRAM or RAM. If the sizes differ, there is a decoder in between.
3. Look for routines that write a loop of output per byte read, test bits with `ASL`/`ROL`/`LSR`, or keep a ring buffer.
4. Look at unexplained data with high entropy again, with the known codecs.
5. Write the result per class in `docs/code/compression.md`: reader, format, callers, or "raw, copied by …".

## What core has

| Name | Format | Used by |
|---|---|---|
| `QuintetLZ` | LZ with a 256-byte ring buffer (filled with `$20`, start `$EF`). Bits: 1 = literal byte, 0 = 8-bit position and 4-bit length. A 2-byte size stands in front; `$0000` or a negative size marks unpacked data | Illusion of Gaia, Robotrek, Soul Blazer |
| `WordRLE` | 16-bit words: bits 0–8 the value, bits 9–15 extra repeats (0–127). No header, no end mark | Brain Lord room maps |
| `PlaneRLE` | One map of 576 cells (1,152 bytes): bit planes of the high bytes with byte and nibble run lengths, then the low bytes. One 0 byte follows each map | RS1 world maps |

## Setting it

```json
"RoomMap": { "extension": "rmap", "type": "Binary", "compressed": true, "compression": "WordRLE" }
```

`compressed` says that the data is packed, `compression` names the algorithm. The first name found counts: file, file type, `config.json`. `config.json` may say `null`. An unknown name is an error.

`compressed` has three states:

| Value | Meaning |
|---|---|
| `true` | Packed |
| Absent, and the type does not set it | Raw data without any header |
| `false` on a file | The game expects packed data here, but this file is stored **unpacked with a 2-byte empty compression header**. Extraction skips the header, rebuild writes it |

Do not write `false` for ordinary raw data: it would lose two bytes. Remove the property instead, or use a raw file type.

`"keepPacked": true` keeps the original packed bytes. Extraction writes each packed file a second time, as the ROM stores it, next to the unpacked one: `<name>.<ext>.packed`. On rebuild, a file whose unpacked data still expands from its `.packed` file gets those bytes back unchanged; a file you edited is packed again. Use it while the packer does not reproduce the original one, so that unchanged assets keep their bytes and their place under `pinnedLayout`. Both files are ROM data: list both in `.gitignore`.

`"uncompress": true` in `config.json` stores the packed files that way on rebuild. The ROM needs more space, and editing is faster. `WordRLE` and `PlaneRLE` are always packed again, because their games can read nothing else.

## A new algorithm

1. Read the decoder in the game completely, including the end condition.
2. Write expander and packer as a Node script in `scripts/analysis/`, and run them on **all** instances in the ROM.
3. **Prove the round trip:** compress(expand(x)) equals the original bytes for every instance, and the packed length ends where the data ends. This tells you the original packer's choices: longest run, minimum run length, how ties are broken.
4. If some instances differ, find the rule. Do not accept "same picture": the SHA gate would fail.
5. Only then propose a codec for core ([13](13-core-changes-and-regression.md)), with unit tests in `test/unit/compression.test.mjs`.

Until then the data stays raw in a file of its own type.

A packer that does better than the original is not a match either. If exact reproduction is impossible, say so in the plan and ask User.

## Checks

- [ ] Every class of data has a line in the compression page
- [ ] Every instance passes the round trip
- [ ] Unpacked size is what the loader expects
- [ ] The file ends where the decoder stops; bytes behind it are mapped separately
