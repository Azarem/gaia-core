import type {
  DecodedBgm,
  MidiControlEvent,
  MidiNoteEvent,
  MidiPitchBendEvent,
  MidiProgramEvent,
  MidiTempoEvent,
  MidiTrackData,
  NspcEvent,
} from '../types.js';
import {
  getSampleName,
  nspcPanToMidi,
  nspcTuningToPitchBend,
  sampleIdToMidiProgram,
  SPC_SLOT_BASE,
} from '../constants.js';
import { slotToSampleId } from '../parse/sfx-parser.js';
import {
  DEFAULT_TEMPO_BYTE,
  nspcTicksToMidiTicks,
  tempoByteToMicrosecondsPerQuarter,
} from './tempo.js';

/**
 * Lead-in silence (in MIDI ticks) prepended before musical content.
 * Gives FluidSynth / VLC time to initialise the SF2 before the first note.
 * 960 ticks = 2 quarter notes ≈ 1–1.5 s depending on tempo.
 */
const LEAD_IN_TICKS = 960;

interface ChannelState {
  program: number;
  sampleId: number;
  currentSlot: number;
  pitchBend: number;
}

/** A value that changes at a MIDI tick (before the lead-in is added). */
interface TimedValue {
  tick: number;
  value: number;
}

/** A change to the song-wide echo state ($F5 / $F6). */
interface EchoChange {
  tick: number;
  /** EON voice bitmask (0 when echo is switched off). */
  voiceMask: number;
  /** Echo send level, 0–127. */
  level: number;
}

/** Song-wide state that every channel shares in the engine. */
interface GlobalTimeline {
  tempos: MidiTempoEvent[];
  /** `$E5` song volume changes, raw parameter byte. */
  songVolume: TimedValue[];
  echo: EchoChange[];
}

interface ChannelOutput {
  notes: MidiNoteEvent[];
  controls: MidiControlEvent[];
  programs: MidiProgramEvent[];
  pitchBends: MidiPitchBendEvent[];
  /** `$ED` channel volume changes, raw parameter byte. */
  channelVolume: TimedValue[];
}

/**
 * Song volume factor from the `$E5` parameter.
 *
 * The engine stores `param − $1E` as the high byte of the song-volume word, so
 * the usable range is `(param − 30) / 255`.
 */
function songVolumeFactor(param: number): number {
  return ((param - 0x1e) & 0xff) / 255;
}

/**
 * Combined CC7 for a channel: channel volume × song volume.
 *
 * The DSP voice amplitude is `(trem × songVol × velocity × channelVol)²`, with
 * every factor normalised to 0..1. General MIDI synths apply
 * `(velocity/127)² × (CC7/127)²`, so the engine's linear factors map linearly
 * onto MIDI values.
 */
function combinedVolumeToCc7(channelVolume: number, songFactor: number): number {
  return Math.max(0, Math.min(127, Math.round(((127 * channelVolume) / 255) * songFactor)));
}

/** EVOL (signed ±127) pair → CC91 send level (0–127). */
function echoLevel(left: number, right: number): number {
  return Math.max(0, Math.min(127, Math.round((Math.abs(left) + Math.abs(right)) / 2)));
}

function processEvents(
  events: NspcEvent[],
  channelIndex: number,
  state: ChannelState,
  decoded: DecodedBgm,
  out: ChannelOutput,
  globals: GlobalTimeline,
  startTick: number,
): number {
  let tick = startTick;

  for (const ev of events) {
    if (ev.kind === 'end') break;

    const midiTick = nspcTicksToMidiTicks(tick);

    switch (ev.kind) {
      case 'tempo':
        globals.tempos.push({
          tick: midiTick,
          microsecondsPerQuarter: tempoByteToMicrosecondsPerQuarter(ev.value),
        });
        break;

      case 'mainVolume':
        globals.songVolume.push({ tick: midiTick, value: ev.value });
        break;

      case 'volume':
        out.channelVolume.push({ tick: midiTick, value: ev.value });
        break;

      case 'pan':
        out.controls.push({
          tick: midiTick,
          channel: channelIndex,
          controller: 10,
          value: nspcPanToMidi(ev.value),
        });
        break;

      case 'tuning':
        state.pitchBend = nspcTuningToPitchBend(ev.value);
        out.pitchBends.push({
          tick: midiTick,
          channel: channelIndex,
          value: state.pitchBend,
        });
        break;

      case 'vibrato':
        out.controls.push({
          tick: midiTick,
          channel: channelIndex,
          controller: 1,
          value: Math.min(127, Math.round((ev.depth / 255) * 127)),
        });
        break;

      case 'vibratoOff':
        out.controls.push({
          tick: midiTick,
          channel: channelIndex,
          controller: 1,
          value: 0,
        });
        break;

      case 'echo':
        globals.echo.push({
          tick: midiTick,
          voiceMask: ev.voiceMask,
          level: echoLevel(ev.volumeLeft, ev.volumeRight),
        });
        break;

      case 'echoOff':
        globals.echo.push({ tick: midiTick, voiceMask: 0, level: 0 });
        break;

      case 'setInstrument': {
        state.currentSlot = ev.slot;
        const sampleId = slotToSampleId(ev.slot, decoded.spcSlots, decoded.sampleIds);
        if (sampleId !== undefined) {
          state.sampleId = sampleId;
          state.program = sampleIdToMidiProgram(sampleId);
          out.programs.push({
            tick: midiTick,
            channel: channelIndex,
            program: state.program,
          });
        }
        break;
      }

      case 'note':
        out.notes.push({
          tick: midiTick,
          midiNote: ev.midiNote,
          velocity: ev.velocity,
          duration: nspcTicksToMidiTicks(ev.gateTime),
          channel: channelIndex,
        });
        tick += ev.duration;
        break;

      case 'rest':
        tick += ev.duration;
        break;
    }
  }

  return tick;
}

/** Latest value at or before `tick` (list is in time order), or `fallback`. */
function valueAt(changes: TimedValue[], tick: number, fallback: number): number {
  let value = fallback;
  for (const c of changes) {
    if (c.tick > tick) break;
    value = c.value;
  }
  return value;
}

function sortedByTick<T extends { tick: number }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.tick - b.item.tick || a.index - b.index)
    .map((x) => x.item);
}

/** Emit CC7 whenever the channel volume or the song volume changes. */
function buildVolumeControls(
  channel: number,
  channelVolume: TimedValue[],
  songVolume: TimedValue[],
): MidiControlEvent[] {
  const chVol = sortedByTick(channelVolume);
  const songVol = sortedByTick(songVolume);
  const ticks = [...new Set([...chVol, ...songVol].map((c) => c.tick))].sort((a, b) => a - b);
  const controls: MidiControlEvent[] = [];
  let last = -1;
  for (const tick of ticks) {
    const ch = valueAt(chVol, tick, 255);
    const songParam = valueAt(songVol, tick, -1);
    const song = songParam < 0 ? 1 : songVolumeFactor(songParam);
    const value = combinedVolumeToCc7(ch, song);
    if (value === last) continue;
    last = value;
    controls.push({ tick, channel, controller: 7, value });
  }
  return controls;
}

/** Emit CC91 (reverb send) for a channel from the song-wide echo state. */
function buildEchoControls(channel: number, echo: EchoChange[]): MidiControlEvent[] {
  const controls: MidiControlEvent[] = [];
  let last = -1;
  for (const change of sortedByTick(echo)) {
    const enabled = ((change.voiceMask >> channel) & 1) === 1;
    const value = enabled ? change.level : 0;
    if (value === last) continue;
    last = value;
    controls.push({ tick: change.tick, channel, controller: 91, value });
  }
  return controls;
}

export function buildMidiTracks(decoded: DecodedBgm): MidiTrackData[] {
  const tracks: MidiTrackData[] = [];
  const globals: GlobalTimeline = { tempos: [], songVolume: [], echo: [] };
  const outputs = new Map<number, { out: ChannelOutput; state: ChannelState }>();

  for (let ch = 0; ch < 8; ch++) {
    const track = decoded.song.channels[ch]!;
    const hasIntro = track.introEvents.some((e) => e.kind !== 'end');
    const hasLoop = track.loopEvents.some((e) => e.kind !== 'end');
    if (!hasIntro && !hasLoop) continue;

    const out: ChannelOutput = {
      notes: [],
      controls: [],
      programs: [],
      pitchBends: [],
      channelVolume: [],
    };

    const defaultSampleId = decoded.sampleIds[0] ?? 0x0f;
    const state: ChannelState = {
      program: sampleIdToMidiProgram(defaultSampleId),
      sampleId: defaultSampleId,
      currentSlot: SPC_SLOT_BASE,
      pitchBend: 8192,
    };

    let endTick = 0;
    if (hasIntro) {
      endTick = processEvents(track.introEvents, ch, state, decoded, out, globals, 0);
    }
    if (hasLoop) {
      processEvents(track.loopEvents, ch, state, decoded, out, globals, endTick);
    }

    // Ensure every channel has at least one program change.
    if (out.programs.length === 0) {
      out.programs.unshift({ tick: 0, channel: ch, program: state.program });
    }

    outputs.set(ch, { out, state });
  }

  const songVolumeChanges = globals.songVolume;
  for (const [ch, { out, state }] of outputs) {
    const controls = [
      ...out.controls,
      ...buildVolumeControls(ch, out.channelVolume, songVolumeChanges),
      ...buildEchoControls(ch, globals.echo),
    ];

    const notes = out.notes;
    for (const n of notes) n.tick += LEAD_IN_TICKS;
    for (const c of controls) c.tick += LEAD_IN_TICKS;
    for (const p of out.programs) p.tick += LEAD_IN_TICKS;
    for (const b of out.pitchBends) b.tick += LEAD_IN_TICKS;

    tracks.push({
      channel: ch,
      name: `Ch ${ch + 1}: ${getSampleName(state.sampleId)}`,
      notes,
      controls,
      programs: out.programs,
      tempos: [],
      pitchBends: out.pitchBends,
    });
  }

  const globalTempos: MidiTempoEvent[] = [
    {
      tick: 0,
      microsecondsPerQuarter: tempoByteToMicrosecondsPerQuarter(DEFAULT_TEMPO_BYTE),
    },
    ...globals.tempos.map((t) => ({ ...t, tick: t.tick + LEAD_IN_TICKS })),
  ];
  globalTempos.sort((a, b) => a.tick - b.tick);
  const dedupedTempos: MidiTempoEvent[] = [];
  for (const t of globalTempos) {
    if (dedupedTempos.length > 0 && dedupedTempos[dedupedTempos.length - 1]!.tick === t.tick) {
      dedupedTempos[dedupedTempos.length - 1] = t;
    } else {
      dedupedTempos.push(t);
    }
  }

  tracks.unshift({
    channel: -1,
    name: 'Conductor',
    notes: [],
    controls: [],
    programs: [],
    tempos: dedupedTempos,
    pitchBends: [],
  });

  return tracks;
}

export function getSongDurationTicks(tracks: MidiTrackData[]): number {
  let max = 0;
  for (const track of tracks) {
    for (const note of track.notes) {
      max = Math.max(max, note.tick + note.duration);
    }
  }
  return max;
}
