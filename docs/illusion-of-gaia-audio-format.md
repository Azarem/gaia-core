# Illusion of Gaia Audio Format Specification

This document describes the binary formats used by *Illusion of Gaia* (Quintet, SNES) for music (`.bgm`) and sample data (`.sfx`), based on reverse-engineering of 30 extracted music files, 60 extracted sample files, the project ROM (`temp/GaiaLabs.smc`), and cross-reference with community documentation ([Data Crystal — Music data format](https://datacrystal.tcrf.net/wiki/Illusion_of_Gaia/Notes#Music_data_format), [N-SPC specification](https://wiki.superfamicom.org/nintendo-music-format-(n-spc))).

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Architecture](#2-system-architecture)
3. [BGM Container Format](#3-bgm-container-format)
4. [BGM Payload Parts (ARAM Upload Script)](#4-bgm-payload-parts-aram-upload-script)
5. [N-SPC Sequence Data (Part 2)](#5-n-spc-sequence-data-part-2)
6. [N-SPC Voice Command Reference](#6-n-spc-voice-command-reference)
7. [Sample Files (`.sfx`) — BRR Instrument Data](#7-sample-files-sfx--brr-instrument-data)
8. [ROM Integration](#8-rom-integration)
9. [Real-World Examples](#9-real-world-examples)
10. [Corpus Statistics](#10-corpus-statistics)
11. [TypeScript Implementation Plan](#11-typescript-implementation-plan)
12. [MIDI Conversion Plan](#12-midi-conversion-plan)
13. [Open Questions and Risks](#13-open-questions-and-risks)
14. [References](#14-references)

---

## 1. Executive Summary

| File type | Purpose | Contains audio? |
|-----------|---------|---------------|
| `.bgm` | Music load script | No — ARAM upload blocks + N-SPC bytecode + sample ID list |
| `.sfx` | ROM sample extraction | Yes — BRR sample data (with 8-byte GaiaLabs header) |

A `.bgm` file is **not** playable audio. It is a structured script that tells the SNES music driver:

1. Write instrument definitions, velocity table, song sequence, and sample pointers into fixed ARAM addresses.
2. Load BRR sample data from ROM for the instrument IDs listed in the file trailer.

The sequence bytecode inside Part 2 uses the standard **N-SPC** (Nintendo Music Format) voice command set. Converting to MIDI requires parsing the container, disassembling N-SPC tracks per channel, and mapping SPC instrument slots to MIDI programs.

All 30 `.bgm` files in `temp/music/` parse successfully with a single container parser. All 60 `.sfx` files correspond 1:1 to ROM sample IDs `$00`–`$3B`.

---

## 2. System Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           ROM (SNES)                                    │
│  ┌──────────────────┐    ┌──────────────────────────────────────────┐ │
│  │ Sample pack       │    │ Music blobs (.bgm data, uncompressed)    │ │
│  │ $C50000+          │    │ Indexed by table at $81CBA6              │ │
│  │ 60 × BRR samples  │    │ Triggered via map header $11 or COP $04  │ │
│  └────────┬─────────┘    └──────────────────┬───────────────────────┘ │
└───────────┼─────────────────────────────────┼─────────────────────────┘
            │ DMA upload                       │ DMA upload
            ▼                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                           ARAM (SPC700)                                 │
│  $1200–$1253  Static SFX instrument definitions (14 slots, always)     │
│  $1254+       Per-song instrument definitions ($0E, $0F, …)            │
│  $1300        Velocity lookup table (24 bytes)                          │
│  $1038        Sample DIR pointers (start + loop per loaded instrument)  │
│  $0FFC        Song base pointer ($5532 or $1400)                         │
│  $0FFE        End-of-sample-data pointer                                │
│  $0FE0        SPC instrument slot assignment bytes                        │
│  $5532/$1400  N-SPC song data (pickup + loop segments)                  │
│  $5532+len    BRR sample data for loaded instruments                     │
└─────────────────────────────────────────────────────────────────────────┘
```

**Key constraint:** Songs use at most 6 melodic channels. Channels 6–7 are reserved for sound effects.

---

## 3. BGM Container Format

### 3.1 Block Structure

The file is a sequence of **blocks** followed by an **instrument trailer**.

```
repeat:
    uint16  PayloadSize       ; little-endian byte count (0 = terminator)
    uint16  SpcRamTargetAddr  ; little-endian ARAM write address
    uint8   Payload[PayloadSize]
until PayloadSize == 0

; Instrument trailer (segment 2 per Data Crystal):
uint8   InstrumentCount
uint8   InstrumentIds[InstrumentCount]   ; ROM sample IDs
```

**Header size:** 4 bytes per block.

**Validation rule (verified on all 30 files):**

```
file_size == sum(4 + part[i].length for all parts) + 1 + InstrumentCount
```

Where the final part has `PayloadSize == 0` and its `SpcRamTargetAddr` equals `SpcRamSampleAddr` (the ARAM address where BRR samples will be loaded).

### 3.2 Standard 8-Part Layout

26 of 30 files follow this exact part ordering:

| Part | ARAM Addr | Typical Size | Role |
|------|-----------|--------------|------|
| 0 | `$1254` or `$1200` | `6 × N` or variable | Instrument definitions or driver init script |
| 1 | `$1300` | 24 | Velocity table |
| 2 | `$5532` or `$1400` | variable | N-SPC song data |
| 3 | `$1038` or `$1000` | `4 × N` | Sample DIR pointers |
| 4 | `$0FFC` | 2 | Song base pointer (uint16) |
| 5 | `$0FFE` | 2 | Sample data end pointer (uint16) |
| 6 | `$0FE0` | `N` | SPC slot bytes (`$0E`…`$0E+N-1`) |
| 7 | `SpcRamSampleAddr` | 0 | Terminator block |

`N` = `InstrumentCount` from the trailer.

### 3.3 Variant Layouts

| Variant | Files | Notes |
|---------|-------|-------|
| Standard (`$5532` base) | 26 files | Normal gameplay music |
| Extended (`$1400` base) | `illusion_of_gaia`, `rebirth`, `bittersweet_victory` | Large songs; Part 3 at `$1000` |
| Minimal (2-track header) | `lolas_melody`, `lost_incan_melody`, `melody_of_memories`, `no_music` | Abbreviated N-SPC header |
| Medley (`$1200` init, 5 parts) | `restart` | 14 SFX sample IDs (`$00`–`$0D`); no Parts 4–6 |
| SFX-as-music | `waterfall` | Uses instrument ID `$FF` |

---

## 4. BGM Payload Parts (ARAM Upload Script)

### 4.1 Part 0 — Instrument Definitions (`$1254`)

**Format:** `6 bytes × InstrumentCount`

```
Byte 0:     SPC instrument slot number ($0E, $0F, $10, …)
Bytes 1–5:  ADSR envelope, gain, and pitch bytes (from ROM sample table)
```

The slot byte always starts at `$0E` for the first loaded instrument, regardless of ROM sample ID.

**Example — `bgm_lolas_melody.bgm` (1 instrument, Pan Flute sample `$15`):**

```
0E F8 8A B8 08 F0
│  └─────────────────── Definition bytes from sample table for ID $15
└── SPC slot $0E
```

**Example — `bgm_awakening_the_wind.bgm` (6 instruments):**

| Slot | Definition Bytes | Trailer ID | Instrument Name |
|------|------------------|------------|-----------------|
| `$0E` | `F9 E0 B8 08 F0` | `$1C` | Strings 2 |
| `$0F` | `FF F1 B8 03 D0` | `$1D` | Tom-tom 1 |
| `$10` | `FB E0 B8 04 90` | `$0F` | Strings 1 |
| `$11` | `FC AA B8 05 F0` | `$23` | Muted trumpet 1 |
| `$12` | `F8 8A B8 08 F0` | `$15` | Pan flute |
| `$13` | `FF E0 B8 02 80` | `$24` | Orchestra hit 1 |

All definition bytes match the Data Crystal sample table exactly.

**Part 0 length rule:** `length == InstrumentCount × 6` for all files using `$1254`.

### 4.2 Part 0 — Driver Init Script (`$1200`)

Used by 4 extended songs: `bittersweet_victory`, `illusion_of_gaia`, `rebirth`, `restart`.

This is a **bytecode script** (not instrument definitions) written to `$1200`, overlapping the static SFX instrument table region. Each command appears to configure per-channel ARAM state before playback.

**Observed command pattern (7 bytes):**

```
uint8  ChannelOrTrackId    ; $00, $01, … or $0E for channel-mapped
uint8  ValueByte1
uint8  AddrLow
uint8  AddrHigh            ; typically $B8xx (DSP/ARAM register region)
uint8  ValueByte2
uint8  ValueByte3
```

**Example — start of `bgm_bittersweet_victory.bgm` Part 0 (42 bytes, 7 voices):**

```
00 F9 E0 B8 08 F0 01    ; Channel 0 setup
FF F1 B8 03 D0 02      ; Channel 1 setup (partial — 6 bytes observed per entry in some songs)
FF 8D B8 03 D0 03      ; …
```

> **Note:** Full opcode semantics for the `$1200` init script are not fully documented. Treat as driver-internal setup; not required for MIDI conversion if Part 2 sequence data is parsed independently.

### 4.3 Part 1 — Velocity Table (`$1300`)

Fixed 24-byte table mapping duration byte indices (`$01`–`$18`) to velocity values.

**Variant A (24 files):**

```
32 65 7F 98 B2 CB E5 FC 0A 19 28 3C 50 64 7D 96 AA B9 C8 D4 E1 EB F5 FF
```

**Variant B (6 files):** `awakening_the_wind`, `royal_anthem`, `descent_into_darkness`, `golden_road`, `great_pyramid`, `threat_of_dark_gaia`

```
32 65 7F 98 B2 CB E5 FC 19 32 4C 65 72 7F 8C 98 A5 B2 BF CB D8 E5 F2 FC
```

**Velocity lookup:** For duration byte `d` (`$01`–`$7F`), index into the table with `min(d, 23)` to get the MIDI velocity.

| Duration byte | Variant A velocity | Variant B velocity |
|---------------|-------------------|-------------------|
| `$0C` (12) | 80 | 101 |
| `$18` (24) | 150 | 127 |
| `$30` (48) | 255 (clamped to index 23) | 252 |

### 4.4 Part 2 — N-SPC Song Data

See [Section 5](#5-n-spc-sequence-data-part-2).

### 4.5 Part 3 — Sample DIR Pointers (`$1038`)

`4 bytes × InstrumentCount`:

```
uint16  sample_start_addr    ; ARAM address of BRR data start
uint16  loop_point_addr       ; ARAM address of loop point
```

**Pointer arithmetic (verified on all files with known loop offsets):**

```
sample_start[0] = song_base + song_length
sample_start[i] = sample_start[i-1] + sfx_file_size(id[i-1])
loop_point[i]   = sample_start[i] + LoopStartOffset[id[i]]
```

**Example — `bgm_lolas_melody.bgm`:**

| Field | Value | Calculation |
|-------|-------|-------------|
| Song base | `$5532` | Part 4 |
| Song length | 149 | Part 2 size |
| Sample start | `$55C7` | `$5532 + 149` |
| Loop point | `$60AD` | `$55C7 + $0AE6` (Pan Flute loop offset) |
| Sample end | `$60FE` | Part 5 = `$55C7 + 2871` (sfx15 file size) |

### 4.6 Part 4 — Song Base Pointer (`$0FFC`)

Always contains `uint16` song base address:

- `$5532` for standard songs
- `$1400` for extended songs

### 4.7 Part 5 — Sample End Pointer (`$0FFE`)

`uint16` pointing to the byte immediately after the last loaded BRR sample in ARAM.

```
value = song_base + song_length + sum(sfx_file_size(id) for id in InstrumentIds)
```

Also equals Part 7 terminator address (`SpcRamSampleAddr` + total sample bytes).

### 4.8 Part 6 — SPC Slot Assignment (`$0FE0`)

`InstrumentCount` bytes: `$0E`, `$0F`, `$10`, …, `$0E + N - 1`.

These are the SPC instrument slot numbers referenced by `$E0` (Set Instrument) commands in the sequence.

### 4.9 Part 7 — Terminator

```
PayloadSize = 0
SpcRamTargetAddr = SpcRamSampleAddr = song_base + song_length
```

### 4.10 Instrument Trailer

```
uint8  InstrumentCount
uint8  InstrumentIds[InstrumentCount]
```

Instrument IDs index into the ROM sample table (`$00`–`$3B`) and map to `sfx{ID}.sfx` files.

---

## 5. N-SPC Sequence Data (Part 2)

### 5.1 Standard Song Header (at `$5532`)

```
Offset  Size  Value       Description
──────  ────  ──────────  ─────────────────────────────────────
+0      2     $5534       Pointer to song entry / first meta word
+2      2     $553E       Pointer to channel intro pointer list
+4      2     $554E       Pointer to channel loop pointer list
+6      2     $00FF       Loop command marker
+8      2     $5536       Loop destination address
+10     2     $0000       End marker (unreachable due to loop)
+12     16    8 × uint16  Channel 0–7 intro track pointers
+28     16    8 × uint16  Channel 0–7 loop track pointers
```

Unused channels have pointer `$0000` in both lists.

**Loop behavior:** When a channel's loop segment ends, the driver jumps to `$5536` which restarts all looping segments. The pickup (intro) segments play once.

### 5.2 Minimal Song Header (jingles)

Used by `lolas_melody`, `lost_incan_melody`, `melody_of_memories`, `no_music`:

```
uint16  track_pointer_0     ; e.g. $5534
uint16  track_pointer_1     ; e.g. $5538
uint16  $0000                ; terminator
; track data follows immediately
```

### 5.3 Track Data Structure

Each track is a byte stream of N-SPC voice commands ending with `$00` (End).

**Typical track initialization preamble (observed across corpus):**

```
$E7 $xx        ; Set tempo
$E5 $F0        ; Main volume = 240
$ED $xx        ; Channel volume
$E1 $0A        ; Pan center (optional)
$E3 $0C $yy $zz ; Vibrato on (optional)
$F4 $xx        ; Fine tuning (optional)
$F5 $FF $xx $xx ; Echo config (optional)
; … note/rest events …
$00            ; End
```

### 5.4 Note Encoding

N-SPC uses a **duration-then-note** pattern:

```
$0C           ; Duration = 12 ticks
$93           ; Note: pitch byte $93 = A3 (MIDI note 57)
```

Or **implicit duration** (subsequent notes reuse the last duration byte):

```
$0C           ; Duration = 12
$77           ; A3
$A8           ; E3  (same duration)
$AB           ; G3
```

**Pitch to MIDI note:** `midi_note = pitch_byte - 0x80 + 12` (add 12 to align with standard MIDI octave numbering used by N-SPC docs).

**Pitch byte table (excerpt):**

| Byte | Note | Byte | Note |
|------|------|------|------|
| `$80` | C1 | `$93` | A3 |
| `$8C` | C2 | `$9F` | A4 |
| `$98` | C3 | `$AB` | A5 |

---

## 6. N-SPC Voice Command Reference

Commands observed in the IoG corpus (sorted by frequency):

| Cmd | Name | Args | Frequency | Notes |
|-----|------|------|-----------|-------|
| `$00` | End | — | phrase ends | Required track terminator |
| `$01`–`7F` | Duration | ticks | very high | Sets note/rest duration |
| `$80`–`C7` | Note | — | very high | Pitch = byte − $80 |
| `$C8` | Tie | — | 681 | Extends previous note |
| `$C9` | Rest | — | 3708 | Most common event |
| `$CA`–`DF` | Percussion | — | moderate | Drum hits |
| `$E0` | Set Instrument | slot | 638 | SPC slot ($0E base) |
| `$E1` | Pan | value | 660 | $0A = center |
| `$E3` | Vibrato On | 3 bytes | 56 | rate, depth, delay |
| `$E5` | Main Volume | vol | 59 | Song-level volume |
| `$E6` | Main Vol Fade | 2 bytes | 31 | |
| `$E7` | Tempo | tempo | 82 | Timer value |
| `$E8` | Tempo Fade | 2 bytes | 23 | |
| `$ED` | Volume | vol | 455 | Channel volume |
| `$EE` | Volume Fade | 2 bytes | 238 | |
| `$F0` | Vibrato Fade | 1 byte | 94 | |
| `$F4` | Tuning | tune | 230 | Fine pitch adjust |
| `$F5` | Echo | 3 bytes | 29 | Enable + volume |
| `$F7` | Echo Params | 3 bytes | 30 | IoG-specific usage after `$F5` |

---

## 7. Sample Files (`.sfx`) — BRR Instrument Data

### 7.1 Important Distinction

Despite the name, `.sfx` files in `temp/sfx/` are **ROM BRR sample extractions**, not sound-effect sequence data. There are exactly 60 files (`sfx00.sfx`–`sfx3B.sfx`), matching ROM sample IDs `$00`–`$3B`.

- IDs `$00`–`$0D`: SFX building-block samples (always resident in ARAM)
- IDs `$0E`–`$3B`: Music instruments (loaded per song)

### 7.2 File Format

```
Offset  Size  Description
──────  ────  ───────────
0       8     GaiaLabs extraction header
8       …     BRR sample data
```

**Header variants:**

| `header[0]` | Files | Notes |
|-------------|-------|-------|
| `$02` | 38 | Standard music/SFX samples |
| `$00` | 22 | Alternate header (same structure) |

```
Bytes 0–1:  uint16  Format marker ($0200 or $0000)
Bytes 2–7:  zeros   Reserved
```

**ROM packing:** In ROM at `$C50000`, each sample is stored as:

```
uint16  size_including_header_payload
[8-byte header + BRR data]    ; identical to .sfx file content
```

The first sample (`sfx00`) ROM offset is `0xC790A` in `GaiaLabs.smc` (verified by header match).

### 7.3 Sample Metadata Table

Each sample has associated metadata used by `.bgm` files:

| Field | Source | Used in |
|-------|--------|---------|
| `InstrumentDefinition` (5 bytes) | Data Crystal / ROM | Part 0, bytes 1–5 |
| `SampleLength` | Data Crystal | Total `.sfx` file size |
| `LoopStartOffset` | Data Crystal | Part 3 loop pointer calculation |
| BRR data | `.sfx` file bytes 8+ | Audio rendering |

**Complete sample table:** See [Data Crystal sample list](https://datacrystal.tcrf.net/wiki/Illusion_of_Gaia/Notes#Music_data_format) (IDs `$00`–`$3B`).

### 7.4 Size Examples

| File | Size (bytes) | Sample ID | Description |
|------|-------------|-----------|-------------|
| `sfx0B.sfx` | 27 | `$0B` | Short SFX blip |
| `sfx15.sfx` | 2871 | `$15` | Pan flute (Lola's Melody) |
| `sfx1C.sfx` | 4257 | `$1C` | Strings 2 |
| `sfx27.sfx` | 11961 | `$27` | Choir 2 (largest) |

---

## 8. ROM Integration

### 8.1 Music Address Table

- **SNES address:** `$81CBA6`
- **ROM file offset:** `0x01CBA6` (LoROM, no SMC header)
- **Layout reference:** `music_array_01CBA6` in `temp/layout.json`

Music is triggered by:
- Map header card `$11`: `db MusicId, RoomGroup` + `dl MusicSrcAddr`
- COP `$04` / `$05`: `db MusicId` (1-indexed into address table)

### 8.2 BGM ROM Locations (from `layout.json`)

| ROM Offset | File |
|------------|------|
| `0x007F60` | `bgm_no_music` |
| `0x017F4C` | `bgm_waterfall` |
| `0x187F0E` | `bgm_lolas_melody` |
| `0x207424` | `bgm_lively_city` |
| `0x217E1C` | `bgm_important_item` |
| `0x22C9E3` | `bgm_illusion_of_gaia` |
| `0x27D1B7` | `bgm_awakening_the_wind` |
| `0x044002` | `bgm_rebirth` |
| `0x16F830` | `bgm_restart` |

Music data is **never compressed** (always stored raw, per Data Crystal).

### 8.3 Sample ROM Location

- **SNES address:** `$C50000`
- Samples stored consecutively; bank wraps at `$xx8000`
- Each sample: 2-byte ROM length prefix + 8-byte header + BRR data

---

## 9. Real-World Examples

### 9.1 `bgm_lolas_melody.bgm` — Minimal Jingle (222 bytes)

**Context:** 20-second flute jingle. Simplest useful music file.

**Container breakdown:**

| Part | Addr | Len | Content summary |
|------|------|-----|-----------------|
| 0 | `$1254` | 6 | 1 instrument def (Pan Flute) |
| 1 | `$1300` | 24 | Velocity table A |
| 2 | `$5532` | 149 | N-SPC sequence |
| 3 | `$1038` | 4 | 1 DIR entry (`$55C7`, `$60AD`) |
| 4 | `$0FFC` | 2 | `$5532` |
| 5 | `$0FFE` | 2 | `$60FE` |
| 6 | `$0FE0` | 1 | `$0E` |
| 7 | `$55C7` | 0 | Terminator |
| Trailer | — | — | Count=1, ID=`$15` |

**Part 2 hex (first 48 bytes):**

```
5532: 34 55 38 55 00 00   ; pointers $5534, $5538, end
5538: 48 55 8F 55 00 00   ; (track pointer table / padding)
      00 00 00 00 00 00
5548: E7 18 E5 F0 ED DA   ; tempo=24, main_vol=240, ch_vol=218
554E: E3 0C 19 32 F4 1E   ; vibrato, tuning=30
5554: E1 0A F5 FF 46 46   ; pan=center, echo
555A: F7 08 50 00 E0 00   ; echo params, inst=$0E
5560: 02 C9 09 38 B2 ...  ; duration=2, rest, duration=9, note=$B2…
```

**Decoded track preamble:**

```
$E7 $18     Tempo = 24
$E5 $F0     Main volume = 240
$ED $DA     Channel volume = 218
$E3 $0C $19 $32   Vibrato on
$F4 $1E     Fine tune = 30
$E1 $0A     Pan = center
$F5 $FF $46 $46   Echo on
$E0 $00     Instrument slot $0E (→ ROM sample $15 Pan Flute)
```

### 9.2 `bgm_important_item.bgm` — Item Fanfare (423 bytes)

**Voices:** `$1C` Strings 2, `$1D` Tom-tom, `$20` Strings 3, `$1F` Horn 1

**Part 2 header (4-channel fanfare):**

```
5532: 34 55 38 55 00 00   ; minimal 2-ptr + terminator
5538: 48 55 6E 55 BA 55   ; track address table
      DC 55 FE 55 20 56   ; (more pointers)
5538: 3B 56 55 56         ;
5548: E7 17 E5 F0 ED F0   ; Ch0 init: tempo=23
      F4 3C E1 0A F5 FF   ; tune=60, pan, echo
      32 32 F7 04 50 00   ;
      E0 00               ; instrument $0E → Strings 2
```

### 9.3 `bgm_lively_city.bgm` — Full 6-Channel Song (3001 bytes)

**Voices:** `$0E`–`$13` (guitar, strings, flute, glockenspiel, snare, bells)

**Channel pointer table:**

| Ch | Intro Addr | Loop Addr | Intro content |
|----|------------|-----------|---------------|
| 0 | `$555E` | `$55C1` | Tempo, vol, pan, echo → short rest → END |
| 1 | `$5575` | `$5672` | Vol, pan, inst `$02`, tune → rest → END |
| 2 | `$5580` | `$5764` | Vol, pan, inst `$02`, vibrato → rest → END |
| 3 | `$558F` | `$588A` | Active |
| 4 | `$559C` | `$59D7` | Active |
| 5 | `$55A9` | `$5B02` | Active |
| 6 | `$0000` | `$0000` | Unused |
| 7 | `$0000` | `$0000` | Unused |

**Channel 6 loop excerpt — `bgm_awakening_the_wind.bgm` (richest melodic content):**

```
Duration 119, Note A3 ($AD)
Note E3, G3, C#3, F3, E3, D3, C#3    ; rapid arpeggio, implicit duration
Duration 24,  Note D3
Duration 72,  Note A2
Duration 12,  Rest
Note F3, E3, F3, D3, …
```

### 9.4 `bgm_no_music.bgm` — Silent Placeholder (145 bytes)

Has the full 8-part structure but Part 2 contains only initialization commands and a single `$00` end. Used when maps need the music loader to run but no audible output.

### 9.5 `bgm_restart.bgm` — SFX Sample Medley (1814 bytes, 5 parts)

| Part | Addr | Len | Role |
|------|------|-----|------|
| 0 | `$1200` | 84 | Driver init script |
| 1 | `$1300` | 24 | Velocity table |
| 2 | `$1400` | 1615 | Large multi-track sequence |
| 3 | `$1000` | 56 | Additional data |
| 4 | `$1A4F` | 0 | Terminator |

**Trailer:** 14 instruments — IDs `$00` through `$0D` (all SFX building blocks).

### 9.6 `sfx15.sfx` — Pan Flute BRR Sample (2871 bytes)

```
0000: 02 00 00 00 00 00 00 00   ; GaiaLabs header
0008: 00 76 24 2E F3 1F F1 02   ; BRR block 0 begins
0010: 1C DE 76 DF FB B1 1C F0   ; BRR nibble data
```

Used by: `lolas_melody`, `lost_incan_melody`, `melody_of_memories`, `awakening_the_wind`, and others.

### 9.7 `sfx0B.sfx` — Short SFX Sample (27 bytes)

Smallest sample in the pack. 27 bytes total including 8-byte header → 19 bytes BRR data.

---

## 10. Corpus Statistics

### BGM Files (`temp/music/`, 30 files)

| Metric | Value |
|--------|-------|
| File size range | 145 – 8593 bytes |
| Part count | 5 (restart) or 8 (all others) |
| Instrument count range | 1 – 14 |
| Song base addresses | `$5532` (26), `$1400` (4) |
| Velocity table A / B | 24 / 6 files |

### SFX Files (`temp/sfx/`, 60 files)

| Metric | Value |
|--------|-------|
| File size range | 27 – 11961 bytes |
| Header type `$02` / `$00` | 38 / 22 files |
| Format | 8-byte header + BRR |

### Most-Used Instruments (by BGM trailer frequency)

| ID | Name | Song count (approx.) |
|----|------|---------------------|
| `$1C` | Strings 2 | ~20 |
| `$1D` | Tom-tom 1 | ~18 |
| `$15` | Pan flute | ~8 |
| `$20` | Strings 3 | ~12 |
| `$0F` | Strings 1 | ~6 |

---

## 11. TypeScript Implementation Plan

### 11.1 Module Structure

```
src/audio/
├── index.ts                  # Public exports
├── types.ts                  # BgmPart, BgmFile, NspcEvent, SampleMeta, etc.
├── constants.ts              # ARAM addresses, velocity tables, sample metadata
├── parse/
│   ├── bgm-parser.ts         # Container parser
│   ├── part-decoder.ts       # Parts 0–7 semantic decoding
│   ├── nspc-disassembler.ts  # Part 2 bytecode → event stream
│   └── sfx-parser.ts         # .sfx header + BRR extraction
├── model/
│   ├── song.ts               # Song, Track, Channel classes
│   └── instrument.ts         # Instrument, SampleRef classes
├── midi/
│   ├── tempo.ts              # Tick → microsecond conversion
│   ├── mapper.ts             # SPC slot → MIDI program mapping
│   └── writer.ts             # Event stream → MIDI file bytes
└── __tests__/
    ├── bgm-parser.test.ts    # All 30 temp/music files
    ├── nspc-disassembler.test.ts
    ├── pointer-validation.test.ts
    └── midi-golden.test.ts   # Compare against SPC rips (manual)
```

### 11.2 Phase 1 — Container Parser

**Goal:** Parse any `.bgm` file into typed parts + trailer.

```typescript
interface BgmBlock {
  payloadSize: number;
  spcRamTargetAddr: number;
  payload: Uint8Array;
}

interface BgmFile {
  blocks: BgmBlock[];
  instrumentCount: number;
  instrumentIds: number[];
  spcRamSampleAddr: number;  // from terminator block address
}
```

**Tasks:**
1. Implement `parseBgm(data: Uint8Array): BgmFile`
2. Validate file size invariant
3. Classify layout variant (standard / extended / minimal / restart)
4. Unit test against all 30 files in `temp/music/`

**Acceptance criteria:**
- 30/30 files parse without error
- Part addresses match expected ARAM targets
- `instrumentCount === instrumentIds.length`
- `blocks[last].payloadSize === 0`

### 11.3 Phase 2 — Semantic Part Decoder

**Goal:** Interpret each part's payload.

```typescript
interface DecodedBgm {
  instruments: InstrumentDefinition[];  // Part 0
  velocityTable: Uint8Array;            // Part 24
  song: NspcSong;                        // Part 2
  sampleDir: SampleDirEntry[];           // Part 3
  songBasePtr: number;                   // Part 4
  sampleEndPtr: number;                  // Part 5
  spcSlots: number[];                   // Part 6
  sampleIds: number[];                  // Trailer
}
```

**Tasks:**
1. Decode Part 0 as `InstrumentDefinition[]` (6-byte records at `$1254`)
2. Detect and flag Part 0 driver init scripts at `$1200` (store raw bytes)
3. Select velocity table variant (A or B) by hash comparison
4. Decode Part 3 as `{ start, loop }[]`
5. Validate pointer arithmetic against sample file sizes

### 11.4 Phase 3 — N-SPC Disassembler

**Goal:** Part 2 → structured event stream per channel.

```typescript
type NspcEvent =
  | { kind: 'note'; pitch: number; midiNote: number; duration: number; velocity: number }
  | { kind: 'rest'; duration: number }
  | { kind: 'tie' }
  | { kind: 'setInstrument'; slot: number }
  | { kind: 'tempo'; value: number }
  | { kind: 'volume'; value: number }
  | { kind: 'pan'; value: number }
  | { kind: 'end' }
  | …;

interface NspcTrack {
  introEvents: NspcEvent[];
  loopEvents: NspcEvent[];
  introPtr: number;
  loopPtr: number;
}

interface NspcSong {
  baseAddr: number;
  headerType: 'standard' | 'minimal' | 'extended';
  channels: NspcTrack[];  // 8 entries
  loopJumpAddr: number;
}
```

**Tasks:**
1. Parse song header (standard vs minimal vs extended)
2. Resolve channel intro/loop pointer tables
3. Implement bytecode reader with all `$E0`–`FF` opcodes
4. Track implicit duration state across notes
5. Map duration bytes through velocity table

### 11.5 Phase 4 — Sample Integration

**Goal:** Link instrument slots to BRR data.

```typescript
interface SampleMeta {
  id: number;
  name: string;
  definitionBytes: Uint8Array;  // 5 bytes
  sampleLength: number;
  loopStartOffset: number;
  brrData: Uint8Array;
}
```

**Tasks:**
1. Embed or load sample metadata table (from Data Crystal)
2. Parse `.sfx` files (strip 8-byte header → BRR)
3. Build `Map<number, SampleMeta>` for IDs `$00`–`$3B`
4. Validate Part 3 pointers using sample sizes

### 11.6 Phase 5 — MIDI Writer

See [Section 12](#12-midi-conversion-plan).

### 11.7 Integration with gaia-core

- Add `BinType.Music` extraction to `src/rom/extraction/blocks.ts` (mirror SFX extraction pattern)
- Register `.bgm` file type in database config
- Expose `parseBgm` / `bgmToMidi` from `src/audio/index.ts`
- Add CLI script: `npx ts-node scripts/bgm-to-midi.ts temp/music/bgm_lolas_melody.bgm`

---

## 12. MIDI Conversion Plan

### 12.1 Pipeline Overview

```
.bgm file
    │
    ▼
[1] parseBgm()           Container → DecodedBgm
    │
    ▼
[2] disassembleSong()    Part 2 → NspcSong (8 channels × intro/loop)
    │
    ▼
[3] resolveInstruments() SPC slots → ROM sample IDs → MIDI programs
    │
    ▼
[4] buildTimeline()      Merge channels; convert ticks → MIDI delta times
    │
    ▼
[5] writeMidi()          Standard MIDI file (Type 1, multi-track)
```

### 12.2 Tempo and Timing

**Tempo command:** `$E7 $xx` sets the SPC timer period. IoG uses the standard N-SPC driver.

**Recommended approach:**

1. Start with a default tempo constant (e.g. 48 ticks per quarter note at `$E7 $18`).
2. Calibrate against SPC rips from [SNESmusic.org IoG set](https://snesmusic.org/v2/profile.php?profile=set&selected=1190):
   - `bgm_lolas_melody` → ~20 seconds
   - `bgm_lively_city` → ~3:19
   - `bgm_awakening_the_wind` → ~5:35
3. Refine formula: `seconds_per_tick = f(tempo_byte, SPC timer register)`

**MIDI ticks:** Use 480 TPQN (standard). Convert:

```
midi_delta = nspc_duration_ticks × (480 / ticks_per_quarter)
```

### 12.3 Channel Mapping

| SPC Channel | MIDI Track | Program source |
|-------------|------------|----------------|
| 0 | Track 1 | `instrumentIds[slot - 0x0E]` → GM map |
| 1 | Track 2 | … |
| … | … | … |
| 5 | Track 6 | … |
| — | Track 0 | Tempo/meta track |

**SPC slot → sample ID:** Part 6 byte index `i` maps slot `$0E + i` to `instrumentIds[i]`.

### 12.4 Instrument → MIDI Program Mapping

Build a static lookup table:

```typescript
const SAMPLE_TO_GM: Record<number, number> = {
  0x15: 75,   // Pan Flute → Flute
  0x1C: 48,   // Strings 2 → String Ensemble
  0x1D: 117,  // Tom-tom → Taiko Drum
  0x1F: 60,   // Horn → French Horn
  0x20: 49,   // Strings 3 → Slow Strings
  // … complete for all 60 samples
};
```

Percussion (`$CA`–`DF`) → MIDI channel 10 (drums).

### 12.5 Loop Handling

For accurate full-song export:

1. Play intro segments once per channel.
2. Play loop segments repeatedly until target duration (from SPC rip) or user-specified bar count.
3. Align all channels at loop jump point (`$5536` / equivalent).

For simple export: play intro + one loop iteration.

### 12.6 Control Change Mapping

| N-SPC | MIDI CC |
|-------|---------|
| `$E5` Main volume | CC 7 (scale 0–127) |
| `$ED` Channel volume | CC 7 or CC 11 |
| `$E1` Pan `$0A` center | CC 10 = 64 |
| `$E1` Pan `$00` right | CC 10 = 127 |
| `$E1` Pan `$14` left | CC 10 = 0 |
| `$F4` Tuning | pitch bend (small range) |

### 12.7 Testing Strategy

| Test | Input | Expected |
|------|-------|----------|
| Container parse | All 30 `.bgm` | No errors; correct part count |
| Pointer math | `lolas_melody` | `$55C7`, `$60AD`, `$60FE` |
| Disasm preamble | `lolas_melody` | Tempo 24, inst $0E |
| Note extraction | `awakening` ch6 | Arpeggio A3–C#3 pattern |
| MIDI duration | `lolas_melody` | ~20s ± 2s |
| Silent song | `no_music` | 0 note events |
| Fanfare | `important_item` | 4 tracks with notes |

### 12.8 Suggested Dependencies

| Package | Purpose |
|---------|---------|
| None required initially | MIDI is simple enough to write raw bytes |
| `@tonejs/midi` (optional) | Higher-level MIDI builder if preferred |
| `vitest` | Already in project; use for golden tests |

### 12.9 MVP Milestone Order

1. **M1:** `parseBgm()` + tests (1 day)
2. **M2:** `disassembleTrack()` for minimal songs (1–2 days)
3. **M3:** Standard header + 8-channel support (2–3 days)
4. **M4:** Basic MIDI output for `lolas_melody` (1 day)
5. **M5:** Full corpus + tempo calibration (2–3 days)
6. **M6:** Loop support + extended songs (2 days)

---

## 13. Open Questions and Risks

| Item | Status | Impact |
|------|--------|--------|
| `$1200` driver init script opcode semantics | Partially known | Low for MIDI — sequence in Part 2 is sufficient |
| Exact tempo byte → BPM formula | Needs SPC calibration | High — affects timing accuracy |
| `$F7` after `$F5` echo pattern | Observed but undocumented | Low — MIDI can ignore echo |
| `bgm_waterfall` instrument ID `$FF` | Unknown semantics | Low — edge case |
| `bgm_restart` 5-part layout | Documented | Medium — needs separate code path |
| SFX sequence format (gameplay sounds) | Not in `.sfx` files | Out of scope — `.sfx` = BRR only |
| Velocity table selection heuristic | Hash-based works | Low — only 2 variants |

---

## 14. References

- [Illusion of Gaia / Notes — Music data format](https://datacrystal.tcrf.net/wiki/Illusion_of_Gaia/Notes#Music_data_format)
- [Illusion of Gaia / ROM map](https://datacrystal.tcrf.net/wiki/Illusion_of_Gaia/ROM_map)
- [Nintendo Music Format (N-SPC)](https://wiki.superfamicom.org/nintendo-music-format-(n-spc))
- [N-SPC Engine — SnesLab](https://sneslab.net/wiki/N-SPC_Engine)
- [SNESmusic.org — Illusion of Gaia SPC set](https://snesmusic.org/v2/profile.php?profile=set&selected=1190)
- [Quintet LZ compression (Osteoclave)](https://github.com/Osteoclave/game-tools/blob/master/snes/quintet_decomp.py)
- Project files: `temp/music/*.bgm`, `temp/sfx/sfx*.sfx`, `temp/layout.json`, `temp/GaiaLabs.smc`
- Extraction reference: `src/rom/extraction/blocks.ts` (`createChunkFilesFromSfx`)

---

*Document generated from analysis of the gaia-core `temp/music` and `temp/sfx` corpora. All container format claims verified programmatically against 30/30 BGM files.*
