# 16 Quintet reference

Facts about the Quintet games (Soul Blazer, Illusion of Gaia, Robotrek) that older versions of this guide presented as general. **Do not assume them for another game.** Structs and commands differ between the three as well; the `structs.json`, `copdef.json` and `stringTypes.json` of each baserom are the source.

## COP state

Scripts use `COP` as a call. In Illusion of Gaia a handler starts with M = 0, X = 0, data bank `$81`, and the actor id in X and D. That is where the default bank `$81` in core comes from. Handlers reached through function pointers may still need overrides.

| Data bank | Decimal | Use |
|---|---|---|
| `$81` | 129 | Actors |
| `$7E` | 126 | Direct WRAM access |

## Illusion of Gaia: structs

| Struct | Members | Use |
|---|---|---|
| `actor-def` | Byte ×3, Code | Start of an actor |
| `thinker-def` | Byte ×2, Code | Background process |
| `actor-spawn` | Byte ×3, `@actor-def` | Actors of a scene |
| `enemy-spawn` | Byte ×3, `@actor-def`, Byte ×3, ends with `$FF` | Enemies of a scene. Parent of `actor-spawn`: byte 6 decides, 0 is an actor |
| `thinker-spawn` | Byte, `@thinker-def` | Thinkers of a scene |
| `spawn-trigger` | Word ×3, ends with `$FFFF` | Conditions for enemies |
| `scene-meta` | Word, `meta<>` list | What a scene loads |
| `warp-def` | `scene-warp`, `stair-warp` | Exits |

`meta<>` is the parent of the scene commands (`display-mode`, `bitmap`, `palette`, `tileset`, `tilemap`, `spritemap`, `music`, `jump`, …), chosen by the first byte.

A scene is found like this: scene id → `&scene-meta` table → meta commands, which name the assets; and scene id → spawn table → `actor-def`. So the two tables give the scene of nearly every asset and actor.

## Illusion of Gaia: blocks

- One block per actor: `actor-def`, its code and its strings. The group is the place.
- `system/` holds the engine, `actors/` what several scenes use, `tables/` global tables, `unused/` dead code.
- Small `_destroy` handlers behind an actor belong to it, unless other blocks use them.

## Illusion of Gaia: DialogString

| Command | Id | Operands | Meaning |
|---|---|---|---|
| `END` | 192 | | End, close the box |
| `DLG` | 193 | x, y | Box position |
| `TPL`, `PAL` | 194, 195 | n | Text palette, palette |
| `ADR` | 197 | Offset, Word | Text from an address |
| `BCD` | 198 | Word, Word | Number from RAM |
| `SIZ` | 199 | w, h | Box size |
| `CLD` | 200 | | Clear the box |
| `PAU` | 201 | n | Pause |
| `RET` | 202 | | End, box stays |
| `N` | 203 | | New line |
| `SKP` | 204 | n | Space |
| `PRT` | 205 | Address | Another string |
| `CLR`, `FIN`, `WAI` | 206–208 | | Clear, finish, wait for a button |
| `JMP` | 209 | Offset | Go on at another string |
| `SFX` | 210 | n | Sound |
| `DEF` | 211 | | Default format |
| `SEP` | 212 | Byte, Word | Separator |
| `DLY` | 213 | n | Delay |
| `LU1`, `LU2` | 214, 215 | n | Dictionary |
| `ESC` | 216 | up to 0 | Raw bytes |
| `BOR`, `NAM` | 217, 218 | n | Border, character name |

The meanings come from the old guide and were not checked again; ids and operands are in `db-us/stringTypes.json`.

## Sound

Soul Blazer, Illusion of Gaia and Robotrek keep sound effects as a list of size and data, walked from the start: Soul Blazer 33 records from `$07:8000` (LoROM, running on across banks), Robotrek 52 from `$C9:0000` and Illusion of Gaia 60 from `$C5:0000` (lower halves only). Each record is a files.json entry; Soul Blazer and Robotrek tie them together with `chain`, and their loaders take the start as labels ([10](10-files-graphics-audio.md#chains-records-a-loader-walks)). Illusion of Gaia's baserom reads them through a pointer table (`SFXTable.patch.asm`), so its records are plain files that may go anywhere. The music format is described in [illusion-of-gaia-audio-format.md](../illusion-of-gaia-audio-format.md).
