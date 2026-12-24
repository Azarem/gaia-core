/**
 * Asset deltas: graphics, palettes, maps and sprites of a patch without the game data in them.
 *
 * An edited font is mostly the font of the game. A delta (`gfx_fonts.bin.delta.json`) says which ranges to copy from
 * the files the user extracted from their own ROM, and holds the other bytes. Copied are
 *
 * - from the file it was made from, the one with the same name: every piece of 16 bytes or more;
 * - from other files: pieces that are recognizably theirs, a tile or more. New art matches unrelated files for a few
 *   bytes all over, mostly zeros. Copying those would tie it to files it has nothing to do with.
 *
 * A file that has neither is stored as new, without sources.
 *
 * A sprite map (`.sprite.asm`, or any assembly that holds nothing else) is data shown as assembly. Its delta is about the bytes, on both sides: names, notes and
 * the number of lines in an extract do not matter. Other assembly has no delta, a patch holds it as it is.
 *
 *   encodeAssetDelta, applyAssetDelta        one file, nothing read from disk
 *   packPatchAssets, unpackPatchAssets       folders
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { readSpriteAsm, spriteAsmToBytes, spriteBytesToAsm, type SpriteAsmText } from '../sprites/sprite-asm';

export const ASSET_DELTA_EXTENSION = '.delta.json';

/** `copy`: source index, first byte, number of bytes. `fill`: byte, how often. `add`: new bytes in base64 */
export type AssetDeltaOp = { copy: [number, number, number] } | { fill: [number, number] } | { add: string };

export interface AssetDelta extends SpriteAsmText {
    format: 1;
    /** The bytes are a sprite map, and the file is its assembly */
    sprite?: true;
    /** Of the finished file */
    size: number;
    sha1: string;
    /** Extracted files that are copied from. The SHA-1 finds them, also after a rename; the name is for messages. */
    sources: { name: string; sha1: string }[];
    ops: AssetDeltaOp[];
}

/** An extracted file, as extraction wrote it */
export interface AssetSource {
    name: string;
    data: Uint8Array;
}

/** From the file of the same name: no piece of this length is ever stored as new bytes ... */
const MIN_PIECE = 16;
/** ... and shorter copies are made too, anywhere or at the same offset */
const MIN_COPY = 8;
const MIN_COPY_IN_PLACE = 4;
/** From another file: one tile of 4 bits per pixel, with enough different bytes to be no coincidence */
const MIN_PIECE_OTHER = 32;
const MIN_VALUES_OTHER = 8;
const MIN_FILL = 8;
const WINDOW = 8;
/** Places of one window that are searched for the longest match. Repeating patterns have more; `pieces` covers those. */
const MAX_PLACES = 16;

const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex');
const hashAt = (data: Uint8Array, at: number) => {
    let hash = 0;
    for (let i = 0; i < WINDOW; i++) hash = Math.imul(hash ^ data[at + i], 0x01000193) + 0x9E3779B9 | 0;
    return (hash ^ hash >>> 15) >>> 0;
};

const isAsm = (name: string) => name.endsWith('.asm');
const decode = (data: Uint8Array) => new TextDecoder().decode(data);
/** Whether the file is a sprite map. A `.sprite.asm` must be one, whatever is wrong with it now. */
function isSprite({ name, data }: AssetSource): boolean {
    if (name.endsWith('.sprite.asm')) return true;
    if (!isAsm(name)) return false;
    const text = decode(data);
    if (!/^\s*sprite[-_]group\s*</m.test(text)) return false;
    try { return spriteAsmToBytes(text).length > 0; } catch { return false; }
}

/** What a delta copies from, and what the SHA-1 of a source is about. Undefined for assembly that is no sprite data. */
function sourceData({ name, data }: AssetSource): Uint8Array | undefined {
    if (!isAsm(name)) return data;
    try { return spriteAsmToBytes(decode(data)); } catch { return undefined; }
}

/** `gfx_fonts` for gfx_fonts.bin and gfx_fonts.raw.bin */
const stem = (name: string) => name.split('.')[0];
const isRecognizable = (data: Uint8Array, at: number, count: number) => count >= MIN_PIECE_OTHER && new Set(data.subarray(at, at + count)).size >= MIN_VALUES_OTHER;

/** Describes `data` (the file `name`) by what it shares with `sources`. */
export function encodeAssetDelta(name: string, data: Uint8Array, sources: AssetSource[]): AssetDelta {
    if (!isSprite({ name, data })) {
        if (isAsm(name)) throw new Error('assembly has no delta: a patch holds it as it is');
        return encodeBytes(name, data, sources.filter(s => !isAsm(s.name)));
    }
    const { bytes, comments, ...text } = readSpriteAsm(decode(data));
    const maps = sources.filter(s => isSprite(s)).flatMap(s => { const bytes = sourceData(s); return bytes ? [{ name: s.name, data: bytes }] : []; });
    const { format, ...delta } = encodeBytes(name, bytes, maps);
    return { format, sprite: true, ...text, ...delta };
}

function encodeBytes(name: string, data: Uint8Array, sources: AssetSource[]): AssetDelta {
    const length = new Uint32Array(data.length), from = new Int32Array(data.length).fill(-1), offset = new Uint32Array(data.length);
    const isBase = sources.map(s => stem(s.name) === stem(name));
    const record = (at: number, count: number, source: number, start: number) => {
        if (count > length[at]) { length[at] = count; from[at] = source; offset[at] = start; }
    };

    const places = new Map<number, number[]>(), seen = new Uint8Array(1 << 16);
    for (let at = 0; at + WINDOW <= data.length; at++) {
        if (isUniform(data, at)) continue;   // a fill, or part of a longer match
        const hash = hashAt(data, at), list = places.get(hash);
        if (!list) { places.set(hash, [at]); seen[hash & 0xFFFF] = 1; } else if (list.length < MAX_PLACES) list.push(at);
    }
    /** Every piece of the target that must be copied if a source has it, and where one does: none may be missed */
    const base = new Map<string, [source: number, start: number] | null>(), other: typeof base = new Map();
    const pieceAt = (bytes: Uint8Array, at: number, count: number) => String.fromCharCode(...bytes.subarray(at, at + count));
    for (let at = 0; at + MIN_PIECE <= data.length; at++) base.set(pieceAt(data, at, MIN_PIECE), null);
    for (let at = 0; at + MIN_PIECE_OTHER <= data.length; at++) if (isRecognizable(data, at, MIN_PIECE_OTHER)) other.set(pieceAt(data, at, MIN_PIECE_OTHER), null);

    // The file it was made from first: it wins when another one has the same bytes
    const order = sources.map((_, i) => i).sort((a, b) => Number(sources[b].name === name) - Number(sources[a].name === name) || Number(isBase[b]) - Number(isBase[a]));
    for (const index of order) {
        const source = sources[index].data;
        if (isBase[index]) {
            for (let at = 0, end = Math.min(data.length, source.length); at < end;) {
                let count = 0;
                while (at + count < end && data[at + count] === source[at + count]) count++;
                if (count >= MIN_COPY_IN_PLACE) record(at, count, index, at);
                at += count + 1;
            }
        }
        const pieces = isBase[index] ? base : other, size = isBase[index] ? MIN_PIECE : MIN_PIECE_OTHER;
        for (let start = 0; start + WINDOW <= source.length; start++) {
            const hash = hashAt(source, start);
            if (!seen[hash & 0xFFFF]) continue;
            const list = places.get(hash);
            if (!list) continue;
            if (start + size <= source.length) {
                const piece = pieceAt(source, start, size);
                if (pieces.get(piece) === null) pieces.set(piece, [index, start]);
            }
            for (const place of list) {
                if (place > 0 && start > 0 && data[place - 1] === source[start - 1] && !isUniform(data, place - 1)) continue;   // found from its start
                let first = place, begin = start, end = place, last = start;
                while (first > 0 && begin > 0 && data[first - 1] === source[begin - 1]) { first--; begin--; }
                while (end < data.length && last < source.length && data[end] === source[last]) { end++; last++; }
                if (isBase[index] ? end - first >= MIN_COPY : isRecognizable(data, first, end - first)) record(first, end - first, index, begin);
            }
        }
    }
    for (const [pieces, size] of [[base, MIN_PIECE], [other, MIN_PIECE_OTHER]] as const) {
        for (let at = 0; at + size <= data.length; at++) {
            const found = length[at] < size && pieces.get(pieceAt(data, at, size));
            if (!found) continue;
            const [index, start] = found, source = sources[index].data;
            let count = size;
            while (at + count < data.length && start + count < source.length && data[at + count] === source[start + count]) count++;
            record(at, count, index, start);
        }
    }
    // The rest of a match is a match too
    for (let at = 1; at < data.length; at++) if (length[at - 1] > 1) record(at, length[at - 1] - 1, from[at - 1], offset[at - 1] + 1);

    const used: number[] = [], ops: AssetDeltaOp[] = [];
    let pending = 0;
    const flush = (end: number) => { if (end > pending) ops.push({ add: Buffer.from(data.subarray(pending, end)).toString('base64') }); };
    for (let at = 0; at < data.length;) {
        let run = 1;
        while (at + run < data.length && data[at + run] === data[at]) run++;
        const count = length[at], source = from[at];
        const minimum = source < 0 ? Infinity : !isBase[source] ? MIN_PIECE_OTHER : offset[at] === at ? MIN_COPY_IN_PLACE : MIN_COPY;
        if (run >= MIN_FILL && run >= count) {
            flush(at);
            ops.push({ fill: [data[at], run] });
            at = pending = at + run;
        } else if (count >= minimum) {
            flush(at);
            if (!used.includes(source)) used.push(source);
            ops.push({ copy: [used.indexOf(source), offset[at], count] });
            at = pending = at + count;
        } else at++;
    }
    flush(data.length);
    return { format: 1, size: data.length, sha1: sha1(data), sources: used.map(i => ({ name: sources[i].name, sha1: sha1(sources[i].data) })), ops };
}

function isUniform(data: Uint8Array, at: number): boolean {
    for (let i = 1; i < WINDOW; i++) if (data[at + i] !== data[at]) return false;
    return true;
}

/** Builds the file again from the extracted files. They are found by SHA-1, those with the right name first. */
export function applyAssetDelta(delta: AssetDelta, files: readonly AssetSource[]): Uint8Array {
    if (delta.format !== 1) throw new Error(`asset delta format ${delta.format} is not supported`);
    const find = (hash: string, among: readonly AssetSource[]) => {
        for (const file of among) { const data = sourceData(file); if (data && sha1(data) === hash) return data; }
        return undefined;
    };
    const sources = delta.sources.map(source => {
        const kind = files.filter(file => isAsm(file.name) === (delta.sprite === true));
        const data = find(source.sha1, kind.filter(file => file.name === source.name)) ?? find(source.sha1, kind.filter(file => file.name !== source.name));
        if (!data) throw new Error(`needs ${source.name} as it was extracted when the delta was made (SHA-1 ${source.sha1})`);
        return data;
    });
    const result = applyBinary(delta, sources);
    if (result.length !== delta.size || sha1(result) !== delta.sha1) throw new Error('the asset delta is damaged: the result is not the file it was made from');
    return delta.sprite ? new TextEncoder().encode(spriteBytesToAsm(result, delta)) : result;
}

function applyBinary(delta: AssetDelta, sources: Uint8Array[]): Uint8Array {
    const result = new Uint8Array(delta.size);
    let at = 0;
    const put = (bytes: Uint8Array) => {
        if (at + bytes.length > result.length) throw new Error('the asset delta is damaged: it holds more than its size');
        result.set(bytes, at);
        at += bytes.length;
    };
    for (const op of delta.ops) {
        if ('add' in op) put(new Uint8Array(Buffer.from(op.add, 'base64')));
        else if ('fill' in op) put(new Uint8Array(Math.min(op.fill[1], delta.size + 1)).fill(op.fill[0]));
        else {
            const [source, start, count] = op.copy;
            if (!sources[source] || start + count > sources[source].length) throw new Error('the asset delta is damaged: it copies from outside its sources');
            put(sources[source].subarray(start, start + count));
        }
    }
    if (at !== delta.size) throw new Error('the asset delta is damaged: it holds less than its size');
    return result;
}

const filesIn = (folder: string): string[] => existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort() : [];
/** The extracted files that a delta can copy from. Each is read when it is needed. */
function assetsIn(extractedDir: string): AssetSource[] {
    return filesIn(extractedDir).filter(path => !/\.(json|fill|packed)$/.test(path)).map(path => {
        let data: Uint8Array | undefined;
        return { name: basename(path), get data() { return data ??= readFileSync(path); } };
    });
}

/**
 * Writes every file of `workDir` to `patchesDir`: a delta, or the file itself for assembly that is no sprite map.
 * Returns what was written, with the number of new bytes (none for assembly). `comments`: those between the data of a
 * sprite map, which its delta does not keep.
 */
export function packPatchAssets(workDir: string, extractedDir: string, patchesDir: string): { file: string; size: number; added?: number; comments?: number }[] {
    const sources = assetsIn(extractedDir);
    return filesIn(workDir).map(path => {
        const name = relative(workDir, path).replaceAll('\\', '/'), target = join(patchesDir, name), data = readFileSync(path);
        mkdirSync(dirname(target), { recursive: true });
        if (isAsm(name) && !isSprite({ name, data })) {
            const text = decode(data).replace(/\r\n/g, '\n');
            writeFileSync(target, text);
            rmSync(target + ASSET_DELTA_EXTENSION, { force: true });   // it would win over the text
            return { file: name, size: Buffer.byteLength(text) };
        }
        let delta: AssetDelta;
        try { delta = encodeAssetDelta(basename(path), data, sources); }
        catch (error) { throw new Error(`${path}: ${(error as Error).message}`); }
        applyAssetDelta(delta, sources);
        writeFileSync(target + ASSET_DELTA_EXTENSION, formatDelta(delta));
        rmSync(target, { force: true });   // the file itself, from before it was packed
        const added = delta.ops.reduce((sum, op) => sum + ('add' in op ? Buffer.from(op.add, 'base64').length : 0), 0);
        return { file: name + ASSET_DELTA_EXTENSION, size: delta.size, added, comments: isAsm(name) ? readSpriteAsm(decode(data)).comments : 0 };
    });
}

/** One op per line, so that Git shows what changed */
const formatDelta = ({ sources, ops, notes, names, ...head }: AssetDelta) => {
    const list = (items: unknown[]) => items.length ? `[\n    ${items.map(item => JSON.stringify(item)).join(',\n    ')}\n  ]` : '[]';
    return `{\n${Object.entries(head).map(([key, value]) => `  "${key}": ${JSON.stringify(value)},\n`).join('')}${notes ? `  "notes": ${list(notes)},\n` : ''}${names ? `  "names": ${JSON.stringify(names, null, 2).replace(/\n/g, '\n  ')},\n` : ''}  "sources": ${list(sources)},\n  "ops": ${list(ops)}\n}\n`;
};

/**
 * Builds every delta of `patchesDir` in `outDir`, in place of what was there. Returns the number of files.
 * When a source has changed, `outDir` stays as it was: it still has the finished files, to pack them again.
 */
export function unpackPatchAssets(patchesDir: string, extractedDir: string, outDir: string): number {
    const deltas = filesIn(patchesDir).filter(path => path.endsWith(ASSET_DELTA_EXTENSION)).map(path => ({ path, delta: JSON.parse(readFileSync(path, 'utf-8')) as AssetDelta }));
    const sources = deltas.length ? assetsIn(extractedDir) : [];
    const files = deltas.map(({ path, delta }) => {
        const file = relative(patchesDir, path).slice(0, -ASSET_DELTA_EXTENSION.length);
        try { return { file, data: applyAssetDelta(delta, sources) }; }
        catch (error) {
            const last = join(outDir, file);
            throw new Error(`${path}: ${(error as Error).message}` + (existsSync(last) ? `. The file from the last build is still there; pack it again: ${last}` : ''));
        }
    });
    rmSync(outDir, { recursive: true, force: true });
    for (const { file, data } of files) {
        mkdirSync(dirname(join(outDir, file)), { recursive: true });
        writeFileSync(join(outDir, file), data);
    }
    return files.length;
}
