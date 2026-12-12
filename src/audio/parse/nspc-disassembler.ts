import { SPC_SLOT_BASE, nspcPitchToMidi } from '../constants.js';
import type { NspcEvent, NspcSong, NspcTrack } from '../types.js';

function readU16LE(data: Uint8Array, offset: number): number {
  return data[offset]! | (data[offset + 1]! << 8);
}

/**
 * Bytes 0–7 of the 24-byte table at ARAM $1300 are gate fractions (indexed by
 * `(DV >> 4) & 7`); bytes 8–23 are velocity values (indexed by `DV & 15`).
 */
const VELOCITY_TABLE_OFFSET = 8;

/** Engine power-on value of the gate fraction ($0F, "nearly legato"). */
const DEFAULT_GATE_FRACTION = 0xfc;

/** Fallback raw velocity before the song has selected one. */
const DEFAULT_VELOCITY_RAW = 0xa0;

/**
 * Raw velocity (0–255) → MIDI velocity (1–127), LINEAR.
 *
 * The DSP voice volume is `(trem × songVol × velocity × channelVol)²`-shaped:
 * every factor is normalised to 0..1 and the product is squared once by the
 * voice-volume stage. MIDI/SF2 synths apply `(vel/127)²` on their own, so a
 * linear raw→MIDI mapping reproduces the engine curve exactly.
 */
function toMidiVelocity(raw: number): number {
  return Math.max(1, Math.min(127, Math.round((127 * raw) / 255)));
}

function lookupVelocityRaw(velocityIndex: number, velocityTable: Uint8Array): number {
  const index = Math.min(VELOCITY_TABLE_OFFSET + velocityIndex, velocityTable.length - 1);
  return velocityTable[index]!;
}

function lookupGateFraction(gateIndex: number, velocityTable: Uint8Array): number {
  return velocityTable[Math.min(gateIndex, VELOCITY_TABLE_OFFSET - 1)]!;
}

/**
 * Ticks a note keeps its key on for one duration segment.
 *
 * Engine behaviour (sub_0c72): the gate counter is `max(1, (dur × gateFraction) >> 8)`.
 * The voice is also keyed off two ticks before the segment ends (when the
 * remaining-tick counter reaches 2), whichever comes first. Segments with
 * a duration below 3 never reach that check and simply run to their end.
 */
function keyOnTicks(duration: number, gateFraction: number): number {
  const gate = Math.max(1, (duration * gateFraction) >> 8);
  return duration >= 3 ? Math.min(gate, duration - 2) : Math.min(gate, duration);
}

/**
 * Persistent channel state that carries over between patterns and from intro to loop.
 * The SPC engine does NOT reset these at pattern boundaries.
 */
export interface TrackDisasmState {
  currentDuration: number;
  currentGateFraction: number;
  /** Raw 0–255 velocity table value, or null until the song selects one. */
  currentVelocityRaw: number | null;
  /** Per-channel transpose ($EA, ARAM $02F0+X), in semitones. */
  channelTranspose: number;
  /** Percussion instrument base ($FA, ARAM $5F). */
  percussionBase: number;
}

/** State shared by all channels of a song. */
export interface SharedSongState {
  /** Global transpose ($E9, ARAM $50), in semitones. */
  globalTranspose: number;
}

function defaultTrackState(): TrackDisasmState {
  return {
    currentDuration: 48,
    currentGateFraction: DEFAULT_GATE_FRACTION,
    currentVelocityRaw: null,
    channelTranspose: 0,
    percussionBase: 0,
  };
}

function toSigned8(value: number): number {
  return value > 127 ? value - 256 : value;
}

export function disassembleTrack(
  data: Uint8Array,
  baseAddr: number,
  trackAddr: number,
  velocityTable: Uint8Array,
  initialState?: TrackDisasmState,
  shared: SharedSongState = { globalTranspose: 0 },
  maxTicks?: number,
): { events: NspcEvent[]; finalState: TrackDisasmState; ticks: number } {
  const events: NspcEvent[] = [];
  const st: TrackDisasmState = initialState ? { ...initialState } : defaultTrackState();
  let offset = trackAddr - baseAddr;
  let ticks = 0;

  if (offset < 0 || offset >= data.length) {
    return { events, finalState: st, ticks };
  }

  /** Most recent sounding note that a following tie ($C8) may extend. */
  const tie: { target: Extract<NspcEvent, { kind: 'note' }> | null } = { target: null };

  const emitNote = (pitchByte: number): void => {
    const note: Extract<NspcEvent, { kind: 'note' }> = {
      kind: 'note',
      pitch: pitchByte,
      midiNote: nspcPitchToMidi(pitchByte) + st.channelTranspose + shared.globalTranspose,
      duration: st.currentDuration,
      gateTime: keyOnTicks(st.currentDuration, st.currentGateFraction),
      velocity: toMidiVelocity(st.currentVelocityRaw ?? DEFAULT_VELOCITY_RAW),
    };
    events.push(note);
    tie.target = note;
    ticks += st.currentDuration;
  };

  while (offset < data.length) {
    if (maxTicks !== undefined && ticks >= maxTicks) break;
    const byte = data[offset]!;

    // $00 ends the track (subroutine returns are only used by the unused $EF).
    if (byte === 0x00) {
      events.push({ kind: 'end' });
      break;
    }

    // Duration, optionally followed by a DV byte. The engine consumes ANY
    // following byte below $80 (including $00) as the DV byte.
    if (byte <= 0x7f) {
      st.currentDuration = byte;
      offset += 1;
      if (offset < data.length && data[offset]! < 0x80) {
        const dv = data[offset]!;
        st.currentGateFraction = lookupGateFraction((dv >> 4) & 0x07, velocityTable);
        st.currentVelocityRaw = lookupVelocityRaw(dv & 0x0f, velocityTable);
        offset += 1;
      }
      continue;
    }

    if (byte <= 0xc7) {
      emitNote(byte);
      offset += 1;
      continue;
    }

    if (byte === 0xc8) {
      // Tie: extends the previous note. The key-off position is that of the
      // LAST segment, so total sounding time = earlier segments + this gate.
      if (tie.target) {
        tie.target.gateTime =
          tie.target.duration + keyOnTicks(st.currentDuration, st.currentGateFraction);
        tie.target.duration += st.currentDuration;
      } else {
        // Nothing sounding to extend (after a rest or at a pattern start).
        events.push({ kind: 'rest', duration: st.currentDuration });
      }
      ticks += st.currentDuration;
      offset += 1;
      continue;
    }

    if (byte === 0xc9) {
      events.push({ kind: 'rest', duration: st.currentDuration });
      tie.target = null;
      ticks += st.currentDuration;
      offset += 1;
      continue;
    }

    if (byte <= 0xdf) {
      // Percussion: select instrument (byte − $CA + percussion base), play fixed note $A4.
      events.push({
        kind: 'setInstrument',
        slot: SPC_SLOT_BASE + (byte - 0xca) + st.percussionBase,
      });
      emitNote(0xa4);
      offset += 1;
      continue;
    }

    switch (byte) {
      case 0xe0:
        events.push({ kind: 'setInstrument', slot: SPC_SLOT_BASE + data[offset + 1]! });
        offset += 2;
        break;
      case 0xe1:
        events.push({ kind: 'pan', value: data[offset + 1]! & 0x1f });
        offset += 2;
        break;
      case 0xe2: // pan slide (time, target)
        offset += 3;
        break;
      case 0xe3:
        events.push({
          kind: 'vibrato',
          delay: data[offset + 1]!,
          rate: data[offset + 2]!,
          depth: data[offset + 3]!,
        });
        offset += 4;
        break;
      case 0xe4:
        events.push({ kind: 'vibratoOff' });
        offset += 1;
        break;
      case 0xe5: // song (main) volume
        events.push({ kind: 'mainVolume', value: data[offset + 1]! });
        offset += 2;
        break;
      case 0xe6: // song volume slide (time, target)
        offset += 3;
        break;
      case 0xe7:
        events.push({ kind: 'tempo', value: data[offset + 1]! });
        offset += 2;
        break;
      case 0xe8: // tempo slide (time, target)
        offset += 3;
        break;
      case 0xe9: // global transpose ($50) — shared by all channels
        shared.globalTranspose = toSigned8(data[offset + 1]!);
        offset += 2;
        break;
      case 0xea: // per-channel transpose ($02F0+X)
        st.channelTranspose = toSigned8(data[offset + 1]!);
        offset += 2;
        break;
      case 0xeb: // tremolo on (delay, rate, depth)
        offset += 4;
        break;
      case 0xec: // tremolo off
        offset += 1;
        break;
      case 0xed:
        events.push({ kind: 'volume', value: data[offset + 1]! });
        offset += 2;
        break;
      case 0xee: // channel volume slide (time, target)
        offset += 3;
        break;
      case 0xef: // call subroutine (addr lo, addr hi, count) — unused by every song
        offset += 4;
        break;
      case 0xf0: // vibrato fade-in
        offset += 2;
        break;
      case 0xf1: // pitch envelope to (delay, length, semitones)
        offset += 4;
        break;
      case 0xf2: // pitch envelope from (delay, length, semitones)
        offset += 4;
        break;
      case 0xf3: // pitch envelope off
        offset += 1;
        break;
      case 0xf4:
        events.push({ kind: 'tuning', value: data[offset + 1]! });
        offset += 2;
        break;
      case 0xf5:
        events.push({
          kind: 'echo',
          voiceMask: data[offset + 1]!,
          volumeLeft: toSigned8(data[offset + 2]!),
          volumeRight: toSigned8(data[offset + 3]!),
        });
        offset += 4;
        break;
      case 0xf6:
        events.push({ kind: 'echoOff' });
        offset += 1;
        break;
      case 0xf7: // echo parameters (delay, feedback, FIR set)
        offset += 4;
        break;
      case 0xf8: // echo volume slide (time, left, right)
        offset += 4;
        break;
      case 0xf9: // pitch slide (delay, length, target note)
        offset += 4;
        break;
      case 0xfa:
        st.percussionBase = data[offset + 1]!;
        offset += 2;
        break;
      case 0xfb:
      case 0xfc:
      case 0xfd:
      case 0xfe: // unused in the IoG engine — 0 params
        offset += 1;
        break;
      case 0xff: // set ADSR (1 param)
        offset += 2;
        break;
      default:
        console.warn(
          `Unknown N-SPC opcode $${byte.toString(16).toUpperCase().padStart(2, '0')} at offset ${offset}, skipping`,
        );
        offset += 1;
        break;
    }
  }

  return { events, finalState: st, ticks };
}

/** Shorten the event list so it spans exactly `limit` ticks (drops events past the cut). */
function trimToTicks(events: NspcEvent[], limit: number): void {
  let acc = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (ev.kind !== 'note' && ev.kind !== 'rest') continue;
    if (acc >= limit) {
      events.length = i;
      return;
    }
    if (acc + ev.duration > limit) {
      ev.duration = limit - acc;
      if (ev.kind === 'note') ev.gateTime = Math.min(ev.gateTime, ev.duration);
    }
    acc += ev.duration;
  }
}

/**
 * Disassemble a sequence of patterns for all 8 channels.
 *
 * The engine plays the patterns in order; every channel of a pattern runs
 * simultaneously, and the pattern ends as soon as the FIRST active channel
 * reaches its $00 terminator — longer channels are cut off, they are not
 * waited for.
 *
 * State (duration, gate, velocity, transposes, percussion base) persists
 * across patterns.
 */
function disassemblePatternSequence(
  patternAddrs: number[],
  sequenceData: Uint8Array,
  baseAddr: number,
  velocityTable: Uint8Array,
  initialStates: TrackDisasmState[],
  shared: SharedSongState,
): { channelEvents: NspcEvent[][]; finalStates: TrackDisasmState[] } {
  const channelEvents: NspcEvent[][] = Array.from({ length: 8 }, () => []);
  const states = initialStates.map((s) => ({ ...s }));

  for (const patternAddr of patternAddrs) {
    const patternOff = patternAddr - baseAddr;
    if (patternOff < 0 || patternOff + 16 > sequenceData.length) continue;

    const ptrs = Array.from({ length: 8 }, (_, ch) => readU16LE(sequenceData, patternOff + ch * 2));

    // Probe pass: how long does each active channel run?
    const probeShared = { ...shared };
    let cut = Infinity;
    for (let ch = 0; ch < 8; ch++) {
      if (!ptrs[ch]) continue;
      const probe = disassembleTrack(
        sequenceData, baseAddr, ptrs[ch]!, velocityTable, states[ch], probeShared,
      );
      cut = Math.min(cut, probe.ticks);
    }
    if (cut === Infinity) continue;

    // Real pass, stopping every channel at the first channel's end.
    for (let ch = 0; ch < 8; ch++) {
      const out = channelEvents[ch]!;
      if (!ptrs[ch]) {
        if (cut > 0) out.push({ kind: 'rest', duration: cut });
        continue;
      }
      const r = disassembleTrack(
        sequenceData, baseAddr, ptrs[ch]!, velocityTable, states[ch], shared, cut,
      );
      trimToTicks(r.events, cut);
      for (const ev of r.events) {
        if (ev.kind !== 'end') out.push(ev);
      }
      states[ch] = r.finalState;
    }
  }

  return { channelEvents, finalStates: states };
}

interface PhrasePlay {
  /** Pattern address (ARAM). */
  addr: number;
  /** Offset of the phrase-list word that selected it. */
  listOffset: number;
}

interface PhraseWalk {
  plays: PhrasePlay[];
  /** Index into `plays` where the endless loop begins, or -1 when the song ends. */
  loopStart: number;
  /** ARAM address the endless-loop command jumps to (0 when the song ends). */
  loopTarget: number;
}

/** Count that the engine treats as an endless loop (255 passes ≈ forever). */
const ENDLESS_REPEAT = 0xff;
const MAX_PATTERN_PLAYS = 4096;

/**
 * Walk the phrase list exactly as the engine does (ARAM $0744–$0780).
 *
 *   word ≥ $0100   pattern address — play it
 *   $0000          end of song
 *   $00nn + addr   repeat command: the first time it is met the counter is
 *                  loaded with nn, then each pass decrements it and jumps to
 *                  `addr` while it is non-zero (nn+1 passes of the body).
 *                  nn = $FF is the endless song loop.
 */
function walkPhraseList(sequenceData: Uint8Array, baseAddr: number, phraseListAddr: number): PhraseWalk {
  const plays: PhrasePlay[] = [];
  let pos = phraseListAddr - baseAddr;
  let counter = 0;
  let steps = 0;

  while (pos >= 0 && pos + 1 < sequenceData.length && plays.length < MAX_PATTERN_PLAYS && steps++ < 100000) {
    const word = readU16LE(sequenceData, pos);
    const wordOffset = pos;
    pos += 2;

    if (word === 0) break;

    if (word >= 0x100) {
      plays.push({ addr: word, listOffset: wordOffset });
      continue;
    }

    if (pos + 1 >= sequenceData.length) break;
    const target = readU16LE(sequenceData, pos);
    pos += 2;

    if (word === ENDLESS_REPEAT) {
      const loopStart = plays.findIndex((p) => p.listOffset >= target - baseAddr);
      return { plays, loopStart, loopTarget: target };
    }

    counter = (counter - 1) & 0xff;
    if (counter & 0x80) counter = word;
    if (counter !== 0) pos = target - baseAddr;
  }

  return { plays, loopStart: -1, loopTarget: 0 };
}

function emptyTrack(): NspcTrack {
  return { introEvents: [], loopEvents: [], introPtr: 0, loopPtr: 0 };
}

/**
 * Disassemble a song.
 *
 *   songBase + 0:  u16 pointer to the phrase list
 *   pattern:       8 × u16 channel pointers (0 = channel unused in this pattern)
 *
 * Patterns before the endless-loop target form the intro; patterns from the
 * loop target to the loop command form the loop body. Songs without an
 * endless loop (jingles) play once and have no loop body.
 */
export function disassembleSong(
  sequenceData: Uint8Array,
  baseAddr: number,
  velocityTable: Uint8Array,
  headerType: NspcSong['headerType'],
): NspcSong {
  const channels: NspcTrack[] = Array.from({ length: 8 }, emptyTrack);
  const phraseListAddr = readU16LE(sequenceData, 0);
  const walk = walkPhraseList(sequenceData, baseAddr, phraseListAddr);

  const introAddrs = walk.plays
    .slice(0, walk.loopStart >= 0 ? walk.loopStart : walk.plays.length)
    .map((p) => p.addr);
  const loopAddrs = walk.loopStart >= 0 ? walk.plays.slice(walk.loopStart).map((p) => p.addr) : [];

  const shared: SharedSongState = { globalTranspose: 0 };
  const defaultStates = Array.from({ length: 8 }, () => defaultTrackState());

  const introResult = disassemblePatternSequence(
    introAddrs, sequenceData, baseAddr, velocityTable, defaultStates, shared,
  );
  const loopResult = disassemblePatternSequence(
    loopAddrs, sequenceData, baseAddr, velocityTable, introResult.finalStates, shared,
  );

  const firstPtr = (addrs: number[], ch: number): number =>
    addrs.length > 0 ? readU16LE(sequenceData, addrs[0]! - baseAddr + ch * 2) : 0;

  for (let ch = 0; ch < 8; ch++) {
    channels[ch] = {
      introPtr: firstPtr(introAddrs, ch),
      loopPtr: firstPtr(loopAddrs, ch),
      introEvents: introResult.channelEvents[ch]!,
      loopEvents: loopResult.channelEvents[ch]!,
    };
  }

  return {
    baseAddr,
    headerType,
    channels,
    loopJumpAddr: walk.loopTarget,
    sequenceData,
  };
}

export function countNoteEvents(song: NspcSong): number {
  let count = 0;
  for (const ch of song.channels) {
    for (const ev of [...ch.introEvents, ...ch.loopEvents]) {
      if (ev.kind === 'note') count += 1;
    }
  }
  return count;
}
