import {
  BRR_SAMPLE_RATE,
  DSP_RATE_PERIODS,
  instrumentPitch,
  SAMPLE_TABLE,
  SPC_FREQ_TABLE_C,
} from '../constants.js';

/**
 * Compute the exact DSP pitch register value for a given instrument at C4.
 *
 * From SPC engine disassembly (ARAM $0592–$05F0):
 *   1. freq_shifted = (freqTable[semitone] × 2) >> (6 − octave)
 *      The code doubles via ASL+ROL *before* the right-shift loop.
 *   2. DSP_pitch = (freq_shifted × instPitch) >> 8   (middle 16 bits)
 *
 * At C4 (octave 3, semitone 0):
 *   freq_shifted = (freqTable[0] × 2) >> 3 = freqTable[0] >> 2 = 535
 *   Equivalently: DSP_pitch ≈ (freqTable[0] × instPitch) >> 10
 */
function dspPitchAtC4(instPitch: number): number {
  const freqShifted = SPC_FREQ_TABLE_C >> 2;
  return ((freqShifted * instPitch) >>> 8) & 0xffff;
}
import {
  decodeBrr,
  pcmToWav,
} from '../brr/decode.js';
import {
  extractBrrFromSfx,
  loopStartOffsetToSampleIndex,
  resolveSfxPath,
} from '../parse/sfx-parser.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export interface DecodedSample {
  id: number;
  name: string;
  pcm: Int16Array;
  loopStart: number;
  /** Always BRR_SAMPLE_RATE — PCM is decoded at native DSP rate. */
  sampleRate: number;
  rootKey: number;
  /** Fine-tune correction in cents (−99 to +99) for integer rootKey rounding. */
  pitchCorrection: number;
  /** SNES DSP ADSR1 byte. */
  adsr1: number;
  /** SNES DSP ADSR2 byte. */
  adsr2: number;
}

/*
 * SNES DSP ADSR → SF2 volume-envelope conversion.
 *
 * The S-DSP envelope is an 11-bit counter (0–2047) stepped at a rate-dependent
 * period (see DSP_RATE_PERIODS):
 *   attack   rate = 2·AR + 1   linear, +32 per step (+1024 at rate 31)
 *   decay    rate = 2·DR + 16  exponential, env −= ((env − 1) >> 8) + 1
 *   sustain  rate = SR         same exponential step, entered when env reaches (SL + 1)/8
 *   release  fixed             −8 per sample (≈ 8 ms from full scale)
 *
 * SF2 envelopes: attack is linear in amplitude (attackVolEnv, seconds);
 * decay is linear in dB (decayVolEnv = time for a 100 dB fall) down to
 * sustainVolEnv (centibels), where it holds until key-off.
 *
 * Instead of tabulating approximate times, the DSP envelope is simulated
 * sample-exactly and the SF2 parameters are derived from the simulation:
 *   • attack time is taken directly from the simulation;
 *   • SR = 0: the decay stage ends in a flat sustain, which SF2 reproduces
 *     exactly (decay time scaled to the simulated time to reach the sustain level);
 *   • SR > 0: the DSP keeps fading after the sustain level, which SF2 cannot
 *     express as a separate stage. The post-attack curve (in dB) is fitted with
 *     one straight line: its intercept becomes initialAttenuation and its slope
 *     the SF2 decay (sustain set to −100 dB).
 */

const DSP_SAMPLE_RATE = 32000;
const ENV_MAX = 0x7ff;

/** SF2 ranges: sustainVolEnv / initialAttenuation are limited to 1440 cB; minimum time is −12000 tc. */
const MIN_TIMECENTS = -12000;
const MAX_TIMECENTS = 8000;
const SF2_SILENCE_CB = 1000;

/** SF2 release time (≈ 10 ms; the DSP releases at −8/sample ≈ 8 ms from full scale). */
const RELEASE_SECONDS = 0.01;

/** Fit window: until the DSP envelope falls below this many dB, or this many seconds. */
const FIT_FLOOR_DB = -60;
const FIT_MAX_SECONDS = 4;

interface SimulatedEnvelope {
  /** Seconds until the attack stage reaches full scale. */
  attackSeconds: number;
  /** Seconds (after the attack) until the sustain level is reached. */
  decaySeconds: number;
  /** Sustain level below peak in dB (positive number). */
  sustainDb: number;
  /** Envelope level in dB (≤ 0) per 1/500 s, starting at the end of the attack. */
  curveDb: number[];
}

function envelopeDb(env: number): number {
  return env <= 0 ? -Infinity : 20 * Math.log10(env / ENV_MAX);
}

function simulateEnvelope(adsr1: number, adsr2: number): SimulatedEnvelope {
  const attackRate = (adsr1 & 0x0f) * 2 + 1;
  const decayRate = ((adsr1 >> 4) & 7) * 2 + 16;
  const sustainLevel = (adsr2 >> 5) & 7;
  const sustainRate = adsr2 & 0x1f;

  const period = (rate: number): number => DSP_RATE_PERIODS[rate]!;
  const sustainBoundary = (sustainLevel + 1) * 0x100;

  let env = 0;
  let stage: 'attack' | 'decay' | 'sustain' = 'attack';
  let attackEnd = 0;
  let decayEnd = 0;
  const curveDb: number[] = [];
  const total = FIT_MAX_SECONDS * DSP_SAMPLE_RATE;
  const curveStep = DSP_SAMPLE_RATE / 500;

  for (let n = 0; n < total; n++) {
    const rate = stage === 'attack' ? attackRate : stage === 'decay' ? decayRate : sustainRate;
    const p = period(rate);
    if (Number.isFinite(p) && n % p === 0) {
      if (stage === 'attack') {
        env += attackRate === 31 ? 1024 : 32;
        if (env >= ENV_MAX) {
          env = ENV_MAX;
          stage = 'decay';
          attackEnd = n;
        }
      } else {
        env -= ((env - 1) >> 8) + 1;
        if (env < 0) env = 0;
        if (stage === 'decay' && env <= sustainBoundary) {
          stage = 'sustain';
          decayEnd = n;
        }
      }
    }
    if (stage !== 'attack' && (n - attackEnd) % curveStep === 0) {
      curveDb.push(envelopeDb(env));
      if (curveDb[curveDb.length - 1]! < FIT_FLOOR_DB) break;
    }
  }

  return {
    attackSeconds: attackEnd / DSP_SAMPLE_RATE,
    decaySeconds: Math.max(0, decayEnd - attackEnd) / DSP_SAMPLE_RATE,
    sustainDb: Math.max(0, -20 * Math.log10(Math.min(ENV_MAX, sustainBoundary) / ENV_MAX)),
    curveDb,
  };
}

function secondsToTimecents(seconds: number): number {
  if (!(seconds > 0)) return MIN_TIMECENTS;
  return Math.max(MIN_TIMECENTS, Math.min(MAX_TIMECENTS, Math.round(1200 * Math.log2(seconds))));
}

function dbToCb(db: number): number {
  return Math.max(0, Math.min(1440, Math.round(db * 10)));
}

/** SF2 instrument-zone generators (operator, amount) for an ADSR byte pair. */
export function adsrToSf2Generators(adsr1: number, adsr2: number): Array<[number, number]> {
  const gens: Array<[number, number]> = [];
  const sim = simulateEnvelope(adsr1, adsr2);
  const sustainRate = adsr2 & 0x1f;

  // Gen 34: attackVolEnv
  gens.push([34, secondsToTimecents(sim.attackSeconds)]);

  if (sustainRate === 0) {
    // Exact: decay to the sustain level, then hold.
    if (sim.sustainDb > 0.05 && sim.decaySeconds > 0) {
      const secondsPer100Db = (100 * sim.decaySeconds) / sim.sustainDb;
      gens.push([36, secondsToTimecents(secondsPer100Db)]); // decayVolEnv
    }
    gens.push([37, dbToCb(sim.sustainDb)]); // sustainVolEnv
  } else {
    // Line fit of the post-attack dB curve: level(t) = −(A0 + s·t).
    const pts = sim.curveDb.filter((v) => Number.isFinite(v));
    const n = pts.length;
    let sumT = 0;
    let sumY = 0;
    let sumTT = 0;
    let sumTY = 0;
    for (let i = 0; i < n; i++) {
      const t = i / 500;
      sumT += t;
      sumY += pts[i]!;
      sumTT += t * t;
      sumTY += t * pts[i]!;
    }
    const denom = n * sumTT - sumT * sumT;
    const slope = denom !== 0 ? (n * sumTY - sumT * sumY) / denom : -1; // dB/s (negative)
    const intercept = (sumY - slope * sumT) / n; // dB at t = 0 (≤ 0 expected)
    const fadeDbPerSecond = Math.max(0.5, -slope);
    const startAttenuationDb = Math.max(0, Math.min(sim.sustainDb + 6, -intercept));

    if (startAttenuationDb > 0.05) gens.push([48, dbToCb(startAttenuationDb)]); // initialAttenuation
    gens.push([36, secondsToTimecents(100 / fadeDbPerSecond)]); // decayVolEnv
    gens.push([37, SF2_SILENCE_CB]); // sustainVolEnv
  }

  // Gen 38: releaseVolEnv
  gens.push([38, secondsToTimecents(RELEASE_SECONDS)]);
  return gens;
}

const SF2_SAMPLE_PAD = 46;

function writePaddedString(str: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  out.set(new TextEncoder().encode(str).subarray(0, length - 1));
  return out;
}

function u32(value: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value >>> 0, true);
  return b;
}

function u16(value: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, value & 0xffff, true);
  return b;
}

function i16(value: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setInt16(0, value, true);
  return b;
}

function chunk(id: string, body: Uint8Array): Uint8Array {
  const idBytes = new TextEncoder().encode(id);
  const out = new Uint8Array(8 + body.length);
  out.set(idBytes);
  out.set(u32(body.length), 4);
  out.set(body, 8);
  return out;
}

function list(type: string, ...children: Uint8Array[]): Uint8Array {
  return chunk('LIST', concat(new TextEncoder().encode(type), ...children));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** SF2 sample header — 46 bytes per SoundFont 2.04 spec. */
function writeSampleHeader(
  name: string,
  start: number,
  end: number,
  loopStart: number,
  loopEnd: number,
  sampleRate: number,
  rootKey: number,
  pitchCorrection: number,
  sampleType: number,
): Uint8Array {
  return concat(
    writePaddedString(name, 20),
    u32(start),
    u32(end),
    u32(loopStart),
    u32(loopEnd),
    u32(sampleRate),
    new Uint8Array([rootKey & 0x7f]),
    new Uint8Array([(pitchCorrection & 0xff)]), // pitch correction in cents
    u16(0), // sample link
    u16(sampleType), // 1=mono, 0=ROM
  );
}

export function loadSamplesFromSfxDir(sfxDir: string): DecodedSample[] {
  const samples: DecodedSample[] = [];
  for (const entry of SAMPLE_TABLE) {
    const path = resolveSfxPath(sfxDir, entry.id);
    if (!path) continue;

    const file = readFileSync(path);
    const brr = extractBrrFromSfx(file, entry.sampleLength);
    const { pcm } = decodeBrr(brr);

    const loopStartSample = loopStartOffsetToSampleIndex(entry.loopStartOffset);
    const loopStart =
      loopStartSample > 0 && loopStartSample < pcm.length ? loopStartSample : 0;

    /*
     * PCM is decoded at BRR_SAMPLE_RATE (32 kHz). The SF2 sampleRate MUST match
     * the decode rate so the player reads the waveform at the correct speed.
     *
     * The IoG SPC engine (ARAM $0592–$05F0) computes DSP pitch at C4 as:
     *   freq_shifted = (freqTable[0] × 2) >> 3 = freqTable[0] >> 2  (octave 3)
     *   DSP_pitch    = (freq_shifted × instPitch) >> 8
     *   playback_rate = BRR_SAMPLE_RATE × DSP_pitch / 4096
     *
     * For the SF2 to match at MIDI note 60 (C4):
     *   rootKey = 60 − 12 × log₂(DSP_pitch / 4096)
     */
    const instPitch = instrumentPitch(entry.definitionBytes);
    const dsp = dspPitchAtC4(instPitch);
    const exactRootKey = 60 - 12 * Math.log2(dsp / 4096);
    const rootKey = Math.max(0, Math.min(127, Math.round(exactRootKey)));
    const pitchCorrection = Math.max(-99, Math.min(99,
      Math.round((rootKey - exactRootKey) * 100)));

    samples.push({
      id: entry.id,
      name: entry.name,
      pcm,
      loopStart,
      sampleRate: BRR_SAMPLE_RATE,
      rootKey,
      pitchCorrection,
      adsr1: entry.definitionBytes[0]!,
      adsr2: entry.definitionBytes[1]!,
    });
  }
  return samples;
}

/** Build SF2: preset number = IoG sample ID, one zone per preset. */
export function buildSoundFont(samples: DecodedSample[]): Uint8Array {
  // --- smpl chunk ---
  // SF2 spec requires 46 zero-padded samples after each sample for interpolation.
  let smplOffset = SF2_SAMPLE_PAD;
  const pcmParts: { data: Int16Array; offset: number }[] = [
    { data: new Int16Array(SF2_SAMPLE_PAD), offset: 0 },
  ];

  interface ShdrEntry {
    name: string;
    start: number;
    end: number;
    loopStart: number;
    loopEnd: number;
    sampleRate: number;
    rootKey: number;
    pitchCorrection: number;
    sampleType: number;
  }
  const shdrEntries: ShdrEntry[] = [];

  for (const s of samples) {
    const start = smplOffset;
    const end = smplOffset + s.pcm.length;
    const hasLoop = s.loopStart > 0 && s.loopStart < s.pcm.length;
    const loopStart = hasLoop ? smplOffset + s.loopStart : end;
    shdrEntries.push({
      name: s.name,
      start,
      end,
      loopStart,
      loopEnd: end,
      sampleRate: s.sampleRate,
      rootKey: s.rootKey,
      pitchCorrection: s.pitchCorrection,
      sampleType: 1, // SF_SAMPLE_MONO
    });
    pcmParts.push({ data: s.pcm, offset: smplOffset });
    smplOffset += s.pcm.length;
    // 46-sample zero padding after each sample (required by SF2 spec for interpolation)
    pcmParts.push({ data: new Int16Array(SF2_SAMPLE_PAD), offset: smplOffset });
    smplOffset += SF2_SAMPLE_PAD;
  }

  const smpl = new Int16Array(smplOffset);
  for (const p of pcmParts) {
    smpl.set(p.data, p.offset);
  }
  const smplBytes = new Uint8Array(smpl.length * 2);
  const dv = new DataView(smplBytes.buffer);
  for (let i = 0; i < smpl.length; i++) dv.setInt16(i * 2, smpl[i]!, true);

  // --- pdta chunk ---
  const phdr: Uint8Array[] = [];
  const pbag: Uint8Array[] = [];
  const pgen: Uint8Array[] = [];
  const inst: Uint8Array[] = [];
  const ibag: Uint8Array[] = [];
  const igen: Uint8Array[] = [];

  let pgenIdx = 0;
  let igenIdx = 0;

  for (let presetId = 0; presetId < 60; presetId++) {
    const sample = samples.find((s) => s.id === presetId);
    const name = sample?.name ?? `Unused $${presetId.toString(16).toUpperCase()}`;

    phdr.push(concat(
      writePaddedString(name, 20),
      u16(presetId),
      u16(0),
      u16(pbag.length),
      u32(0),
      u32(0),
      u16(0),
      u16(0), // pad to 38 bytes
    ));
    pbag.push(concat(u16(pgenIdx), u16(0)));

    if (sample) {
      const instIdx = inst.length;
      pgen.push(concat(u16(41), i16(instIdx))); // genInstrument
      pgenIdx += 1;

      inst.push(concat(writePaddedString(name, 20), u16(ibag.length)));
      ibag.push(concat(u16(igenIdx), u16(0)));

      const shdrIdx = samples.indexOf(sample);
      const hasLoop = sample.loopStart > 0 && sample.loopStart < sample.pcm.length;

      // Volume envelope from the SNES DSP ADSR1/ADSR2 bytes (bit 7 of ADSR1 selects ADSR mode).
      const zoneGens: Array<[number, number]> = [];
      if ((sample.adsr1 & 0x80) !== 0) {
        zoneGens.push(...adsrToSf2Generators(sample.adsr1, sample.adsr2));
      }

      // Gen 52: fineTune (cents) — use this instead of SHDR pitchCorrection
      // for maximum SF2 player compatibility (some players ignore SHDR correction).
      if (sample.pitchCorrection !== 0) {
        zoneGens.push([52, sample.pitchCorrection]);
      }

      zoneGens.push([54, hasLoop ? 1 : 0]); // gen 54 = sampleModes (1=loop)
      zoneGens.push([53, shdrIdx]); // gen 53 = sampleID (must be last in zone)
      for (const [operator, amount] of zoneGens) {
        igen.push(concat(u16(operator), i16(amount)));
      }
      igenIdx += zoneGens.length;
    }
  }

  // Terminal records (required)
  phdr.push(concat(writePaddedString('EOP', 20), u16(65535), u16(0), u16(pbag.length), u32(0), u32(0), u16(0), u16(0)));
  pbag.push(concat(u16(pgenIdx), u16(0)));
  pgen.push(concat(u16(0), i16(0)));

  inst.push(concat(writePaddedString('EOI', 20), u16(ibag.length)));
  ibag.push(concat(u16(igenIdx), u16(0)));
  igen.push(concat(u16(0), i16(0)));

  // SHDR pitchCorrection is zeroed — correction lives in gen 52 (fineTune)
  // in the instrument zone, for maximum player compatibility.
  const shdrChunks: Uint8Array[] = shdrEntries.map((s) =>
    writeSampleHeader(
      s.name,
      s.start,
      s.end,
      s.loopStart,
      s.loopEnd,
      s.sampleRate,
      s.rootKey,
      0, // pitchCorrection = 0 (moved to gen 52)
      s.sampleType,
    ),
  );
  shdrChunks.push(
    writeSampleHeader('EOS', smplOffset, smplOffset, smplOffset, smplOffset, BRR_SAMPLE_RATE, 60, 0, 0),
  );

  const pdta = concat(
    chunk('phdr', concat(...phdr)),
    chunk('pbag', concat(...pbag)),
    chunk('pmod', new Uint8Array(10)), // terminal modulator list
    chunk('pgen', concat(...pgen)),
    chunk('inst', concat(...inst)),
    chunk('ibag', concat(...ibag)),
    chunk('imod', new Uint8Array(10)), // terminal modulator list
    chunk('igen', concat(...igen)),
    chunk('shdr', concat(...shdrChunks)),
  );

  const sdta = chunk('smpl', smplBytes);
  const infoList = list('INFO',
    chunk('ifil', concat(u16(2), u16(4))),
    chunk('INAM', writePaddedString('Illusion of Gaia', 20)),
  );
  const body = concat(infoList, list('sdta', sdta), list('pdta', pdta));

  return concat(
    new TextEncoder().encode('RIFF'),
    u32(4 + body.length),
    new TextEncoder().encode('sfbk'),
    body,
  );
}

export function buildSoundFontFromSfxDir(sfxDir: string): Uint8Array {
  return buildSoundFont(loadSamplesFromSfxDir(sfxDir));
}

/**
 * Export raw BRR→PCM as 32 kHz WAV files (lossless, round-trip safe).
 *
 * NO resampling, NO loop extension. The WAV contains the exact decoded
 * BRR PCM at the native DSP rate. This allows re-encoding back to
 * identical BRR data.
 */
export function exportSampleWavs(sfxDir: string, outputDir: string): number {
  mkdirSync(outputDir, { recursive: true });
  const sfxWavDir = join(sfxDir, 'wav');
  mkdirSync(sfxWavDir, { recursive: true });
  let count = 0;
  for (const entry of SAMPLE_TABLE) {
    const path = resolveSfxPath(sfxDir, entry.id);
    if (!path) continue;
    const file = readFileSync(path);
    const brr = extractBrrFromSfx(file, entry.sampleLength);
    const { pcm } = decodeBrr(brr);

    const wav = pcmToWav(pcm, BRR_SAMPLE_RATE);
    const hex = entry.id.toString(16).padStart(2, '0');
    const safe = entry.name.replace(/[^\w\s-]/g, '').replace(/\s+/g, '_').toLowerCase();
    writeFileSync(join(outputDir, `sfx${hex}_${safe}.wav`), wav);
    writeFileSync(join(sfxWavDir, `sfx${hex}.wav`), wav);
    count += 1;
  }
  return count;
}
