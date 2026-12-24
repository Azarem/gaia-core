/**
 * Asset deltas: graphics, palettes, maps and sprites of a patch without the game data in them.
 *
 * An edited font is mostly the font of the game. A delta (`gfx_fonts.bin.delta.json`) says which ranges to copy from
 * the files the user extracted from their own ROM, and holds only the bytes that are in none of them.
 *
 *   encodeAssetDelta, applyAssetDelta        one file, nothing read from disk
 *   packPatchAssets, unpackPatchAssets       folders
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

export const ASSET_DELTA_EXTENSION = '.delta.json';

/** `copy`: source index, offset, length. `fill`: byte, length. `add`: new bytes in base64. */
export type AssetDeltaOp = { copy: [number, number, number] } | { fill: [number, number] } | { add: string };

export interface AssetDelta {
    format: 1;
    /** Of the finished file */
    size: number;
    sha1: string;
    /** Extracted files that are copied from. The SHA-1 finds them, also after a rename; the name is for messages. */
    sources: { name: string; sha1: string }[];
    ops: AssetDeltaOp[];
}

export interface AssetSource {
    name: string;
    data: Uint8Array;
}

/** Shortest copy from any source: no longer piece of a source is ever stored as new bytes */
const MIN_COPY = 16;
/** Shortest copy from the file of the same name, anywhere and at the same offset */
const MIN_COPY_OWN = 8;
const MIN_COPY_IN_PLACE = 4;
const MIN_FILL = 8;
const WINDOW = 8;
/** Places of one window in the target that are looked at; more only happen in repeating patterns */
const MAX_PLACES = 16;

const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex');
const hashAt = (data: Uint8Array, at: number) => {
    let hash = 0;
    for (let i = 0; i < WINDOW; i++) hash = Math.imul(hash ^ data[at + i], 0x01000193) + 0x9E3779B9 | 0;
    return (hash ^ hash >>> 15) >>> 0;
};

/** Describes `data` (the file `name`) by what it shares with `sources`. */
export function encodeAssetDelta(name: string, data: Uint8Array, sources: AssetSource[]): AssetDelta {
    const length = new Uint32Array(data.length), from = new Int32Array(data.length).fill(-1), offset = new Uint32Array(data.length);
    const record = (at: number, count: number, source: number, start: number) => {
        if (count > length[at]) { length[at] = count; from[at] = source; offset[at] = start; }
    };

    const places = new Map<number, number[]>(), seen = new Uint8Array(1 << 16);
    for (let at = 0; at + WINDOW <= data.length; at++) {
        if (data.subarray(at, at + WINDOW).every(b => b === data[at])) continue;   // a fill, or part of a longer match
        const hash = hashAt(data, at), list = places.get(hash);
        if (!list) { places.set(hash, [at]); seen[hash & 0xFFFF] = 1; } else if (list.length < MAX_PLACES) list.push(at);
    }

    // The file of the same name first: it wins when another one has the same bytes
    const order = sources.map((_, i) => i).sort((a, b) => Number(sources[b].name === name) - Number(sources[a].name === name));
    for (const index of order) {
        const source = sources[index].data, isOwn = sources[index].name === name;
        const minimum = isOwn ? MIN_COPY_OWN : MIN_COPY;
        if (isOwn) {
            for (let at = 0, end = Math.min(data.length, source.length); at < end;) {
                let count = 0;
                while (at + count < end && data[at + count] === source[at + count]) count++;
                if (count >= MIN_COPY_IN_PLACE) record(at, count, index, at);
                at += count + 1;
            }
        }
        for (let start = 0; start + WINDOW <= source.length; start++) {
            const hash = hashAt(source, start);
            if (!seen[hash & 0xFFFF]) continue;
            for (const place of places.get(hash) ?? []) {
                if (place > 0 && start > 0 && data[place - 1] === source[start - 1] && !isUniform(data, place - 1)) continue;   // found from its start
                let first = place, begin = start, end = place, last = start;
                while (first > 0 && begin > 0 && data[first - 1] === source[begin - 1]) { first--; begin--; }
                while (end < data.length && last < source.length && data[end] === source[last]) { end++; last++; }
                if (end - first >= minimum) record(first, end - first, index, begin);
            }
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
        const minimum = source < 0 ? Infinity : sources[source].name !== name ? MIN_COPY : offset[at] === at ? MIN_COPY_IN_PLACE : MIN_COPY_OWN;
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

/** Builds the file again. `find` returns an extracted file by its SHA-1. */
export function applyAssetDelta(delta: AssetDelta, find: (sha1: string, name: string) => Uint8Array | undefined): Uint8Array {
    if (delta.format !== 1) throw new Error(`asset delta format ${delta.format} is not supported`);
    const sources = delta.sources.map(source => {
        const data = find(source.sha1, source.name);
        if (!data) throw new Error(`needs ${source.name} as extracted from the original ROM (SHA-1 ${source.sha1}); extract again`);
        return data;
    });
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
    if (at !== delta.size || sha1(result) !== delta.sha1) throw new Error('the asset delta is damaged: the result is not the file it was made from');
    return result;
}

const filesIn = (folder: string): string[] => existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort() : [];
const isText = (path: string) => path.endsWith('.asm');
/** Extracted files that art can come from. Code and text are not: they have address tags, and patches name them. */
const isAsset = (path: string) => !/\.(json|fill|packed)$/.test(path) && (!isText(path) || path.endsWith('.sprite.asm'));
/** Assembly has LF line ends, whatever Git or an editor made of them */
const readAsset = (path: string): Uint8Array => isText(path) ? Buffer.from(readFileSync(path, 'utf-8').replace(/\r\n/g, '\n')) : readFileSync(path);

/** Writes a delta to `patchesDir` for every file in `workDir`. Returns what was written, with the number of new bytes. */
export function packPatchAssets(workDir: string, extractedDir: string, patchesDir: string): { file: string; size: number; added: number }[] {
    const sources = filesIn(extractedDir).filter(isAsset).map(path => ({ name: basename(path), text: isText(path), data: readAsset(path) }));
    return filesIn(workDir).map(path => {
        const data = readAsset(path), name = basename(path);
        const delta = encodeAssetDelta(name, data, sources.filter(s => s.text === isText(path)));
        applyAssetDelta(delta, hash => sources.find(s => sha1(s.data) === hash)?.data);
        const file = relative(workDir, path).replaceAll('\\', '/') + ASSET_DELTA_EXTENSION;
        mkdirSync(dirname(join(patchesDir, file)), { recursive: true });
        writeFileSync(join(patchesDir, file), formatDelta(delta));
        return { file, size: data.length, added: delta.ops.reduce((sum, op) => sum + ('add' in op ? Buffer.from(op.add, 'base64').length : 0), 0) };
    });
}

/** One op per line, so that Git shows what changed */
const formatDelta = ({ sources, ops, ...head }: AssetDelta) => {
    const list = (items: unknown[]) => items.length ? `[\n    ${items.map(i => JSON.stringify(i)).join(',\n    ')}\n  ]` : '[]';
    return `{\n${Object.entries(head).map(([key, value]) => `  "${key}": ${JSON.stringify(value)},\n`).join('')}  "sources": ${list(sources)},\n  "ops": ${list(ops)}\n}\n`;
};

/** Builds every delta of `patchesDir` in `outDir`, which is emptied first. Returns the number of files. */
export function unpackPatchAssets(patchesDir: string, extractedDir: string, outDir: string): number {
    rmSync(outDir, { recursive: true, force: true });
    const deltas = filesIn(patchesDir).filter(path => path.endsWith(ASSET_DELTA_EXTENSION));
    if (!deltas.length) return 0;
    const byHash = new Map<string, Uint8Array>();
    for (const path of filesIn(extractedDir).filter(isAsset)) { const data = readAsset(path); byHash.set(sha1(data), data); }
    for (const path of deltas) {
        const out = join(outDir, relative(patchesDir, path).slice(0, -ASSET_DELTA_EXTENSION.length));
        let data: Uint8Array;
        try { data = applyAssetDelta(JSON.parse(readFileSync(path, 'utf-8')), hash => byHash.get(hash)); }
        catch (error) { throw new Error(`${path}: ${(error as Error).message}`); }
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, data);
    }
    return deltas.length;
}
