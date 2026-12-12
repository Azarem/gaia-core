import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { parseBgm } from '../src/audio/parse/bgm-parser.ts';
import { decodeBgm } from '../src/audio/parse/part-decoder.ts';
import { bgmToMidi } from '../src/audio/midi/writer.ts';
import { countNoteEvents } from '../src/audio/parse/nspc-disassembler.ts';
import { buildSoundFontFromSfxDir, exportSampleWavs } from '../src/audio/sf2/writer.ts';
import { SF2_FILENAME } from '../src/audio/constants.ts';

const DEFAULT_INPUT = join(process.cwd(), 'temp');
const DEFAULT_OUTPUT = join(process.cwd(), 'temp', 'midi');

function usage(): void {
  console.log(`Usage: npx tsx scripts/iog-to-midi.ts [options]

Convert Illusion of Gaia .bgm music to MIDI + SoundFont (Data Crystal samples).

Options:
  --input,  -i   Input directory (default: temp/)
  --output, -o   Output directory (default: temp/midi/)
  --no-sf2       Skip SoundFont generation
  --wav-only     Export sample WAV files only (no SF2)
  --help,   -h   Show this help

Output:
  *.mid              Type 1 MIDI (program = sample ID $00–$3B)
  ${SF2_FILENAME}  SoundFont built from temp/sfx/*.sfx BRR samples
  samples/*.wav      Decoded BRR at 44100 Hz with loop preview (when SF2 is built)

Load ${SF2_FILENAME} in your DAW alongside the .mid file for accurate timbres.
GM fallback synths will NOT match the original SPC sound.
`);
}

function parseArgs(argv: string[]): {
  input: string;
  output: string;
  buildSf2: boolean;
  wavOnly: boolean;
} {
  let input = DEFAULT_INPUT;
  let output = DEFAULT_OUTPUT;
  let buildSf2 = true;
  let wavOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--input' || arg === '-i') input = argv[++i] ?? input;
    else if (arg === '--output' || arg === '-o') output = argv[++i] ?? output;
    else if (arg === '--no-sf2') buildSf2 = false;
    else if (arg === '--wav-only') { buildSf2 = false; wavOnly = true; }
    else if (!arg.startsWith('-')) input = arg;
  }

  return { input, output, buildSf2, wavOnly };
}

function convertBgmFile(bgmPath: string, outputDir: string): { ok: boolean; notes: number; error?: string } {
  const name = basename(bgmPath, extname(bgmPath));
  try {
    const data = readFileSync(bgmPath);
    const bgm = parseBgm(new Uint8Array(data));
    const decoded = decodeBgm(bgm, name);
    const noteCount = countNoteEvents(decoded.song);
    const midi = bgmToMidi(decoded, name);
    writeFileSync(join(outputDir, `${name}.mid`), midi);
    return { ok: true, notes: noteCount };
  } catch (err) {
    return { ok: false, notes: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

function main(): void {
  const { input, output, buildSf2, wavOnly } = parseArgs(process.argv.slice(2));
  const musicDir = join(input, 'music');
  const sfxDir = join(input, 'sfx');

  if (!existsSync(musicDir)) {
    console.error(`Music directory not found: ${musicDir}`);
    process.exit(1);
  }

  mkdirSync(output, { recursive: true });

  if (wavOnly && existsSync(sfxDir)) {
    const wavDir = join(output, 'samples');
    const count = exportSampleWavs(sfxDir, wavDir);
    console.log(`Exported ${count} sample WAV files:`);
    console.log(`  ${join(wavDir, 'sfx15_pan_flute.wav')}  (and others)`);
    console.log(`  ${join(sfxDir, 'wav', 'sfx15.wav')}  (44100 Hz WAV — open in VLC, NOT the .sfx files)`);
    return;
  }

  if (buildSf2 && existsSync(sfxDir)) {
    try {
      const sf2 = buildSoundFontFromSfxDir(sfxDir);
      writeFileSync(join(output, SF2_FILENAME), sf2);
      const wavCount = exportSampleWavs(sfxDir, join(output, 'samples'));
      console.log(`Built ${SF2_FILENAME} (${sf2.length} bytes) + ${wavCount} WAV samples\n`);
    } catch (err) {
      console.warn(`Warning: SF2 generation failed: ${err instanceof Error ? err.message : err}\n`);
    }
  }

  const bgmFiles = readdirSync(musicDir).filter((f) => f.endsWith('.bgm')).sort();
  console.log(`Converting ${bgmFiles.length} BGM files from ${musicDir}`);
  console.log(`Output: ${output}\n`);

  let succeeded = 0;
  let failed = 0;
  let silent = 0;

  for (const file of bgmFiles) {
    const result = convertBgmFile(join(musicDir, file), output);
    const base = basename(file, '.bgm');
    if (result.ok) {
      succeeded += 1;
      if (result.notes === 0) {
        silent += 1;
        console.log(`  ✓ ${base}.mid  (silent / no notes)`);
      } else {
        console.log(`  ✓ ${base}.mid  (${result.notes} notes)`);
      }
    } else {
      failed += 1;
      console.log(`  ✗ ${base}  — ${result.error}`);
    }
  }

  console.log(`\nDone: ${succeeded} converted, ${failed} failed, ${silent} silent.`);
  if (failed > 0) process.exit(1);
}

main();
