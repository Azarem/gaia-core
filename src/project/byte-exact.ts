import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DbConfig } from '../database/config';
import type { DbGameRomModule } from '../database/modules';
import { DbRootUtils } from '../database/root';
import type { DbRoot } from '../database/root';
import { BlockReader } from '../rom/extraction/blocks';
import { BlockWriter } from '../rom/extraction/writer';
import { RomWriter } from '../rom/rebuild/writer';
import { ChunkFile } from '../types/files';
import { saveFileAsBinary } from '../utils/file';
import { assertExtractComplete } from './extract-state';

/** File type given to files that the copy of the mapping takes with their header */
const RAW_FILE_TYPE = 'ByteExactRaw';

/** [start, end) in the ROM, and the type of what follows it where that is not the type of the block without its `&` */
export type RawRange = [start: number, end: number, next?: string];

export interface ByteExactOptions {
    /** Config values that differ from the normal build, such as header vectors the game does not use */
    config?: Partial<DbConfig>;
    /** Per block: ranges the asm cannot express (records that share a tail, 3-byte records in a word list), kept as bytes */
    rawRanges?: Record<string, RawRange[]>;
    /** Rewrites that send a reference to another place than the original does; the others only name an address */
    dropRewrites?: number[];
}

export interface ByteExactTestOptions {
    /** The original ROM */
    romPath: string | undefined;
    /** Environment variable that holds `romPath`, named in the message when the ROM is missing */
    romVariable?: string;
    /** The extract to test. Default `./extracted` */
    extractedPath?: string;
    /** Command named in the message when the extract is missing or incomplete. Default `npm run extract` */
    extractCommand?: string;
    /** Where the rebuilt ROM goes. Default `./rebuilt/pinned-test.smc` */
    outPath?: string;
    /**
     * For a ROM whose asm in `extractedPath` is not exact (see `byteExactModule`): only the other files are taken from
     * there, and the asm is read from the ROM again, in memory, with these exceptions. `{}` for no exceptions.
     */
    mapping?: ByteExactOptions;
}

export interface ByteExactResult {
    passed: boolean;
    sha1: string;
    expectedSha1: string;
    /** Bytes that differ, with those one ROM has more than the other */
    differing: number;
    outPath: string;
}

/**
 * Byte-exact test, for automated tests only: rebuilds an extract alone, without baserom patches or modules, with
 * `pinnedLayout` on, and compares the result with the original ROM. All settings are made in memory: the normal rebuild
 * keeps those of config.json, and nothing is written but the ROM.
 */
export async function testByteExact(module: DbGameRomModule, options: ByteExactTestOptions): Promise<ByteExactResult> {
    const {
        romPath, romVariable = 'ROM_PATH', extractedPath = './extracted', extractCommand = 'npm run extract',
        outPath = './rebuilt/pinned-test.smc', mapping,
    } = options;
    if (!romPath || !existsSync(romPath)) throw new Error(`Original ROM not found: ${romPath ?? ''} (set ${romVariable} in .env.local)`);
    if (!existsSync(extractedPath)) throw new Error(`${extractedPath} not found; run ${extractCommand}`);
    assertExtractComplete(extractedPath, extractCommand);

    const exactModule = mapping ? byteExactModule(module, mapping) : module;
    const pinnedRoot = () => {
        const config = { ...exactModule.config, pinnedLayout: true };
        if (mapping) Object.assign(config, { keepPacked: true, uncompress: false });
        return DbRootUtils.fromGameModule({ ...exactModule, config });
    };

    const original = new Uint8Array(readFileSync(romPath));
    const root = pinnedRoot();
    let sources = await DbRootUtils.applyFolder(root, extractedPath);
    if (mapping) {
        console.log('Byte-exact test: reads the asm from the ROM a second time, in memory. The extracted asm is made for reading, and leaves out what byteExact.json lists');
        const fromRom = readExactSources(original, pinnedRoot(), root);
        const names = new Set(fromRom.map(file => file.name));
        sources = [...sources.filter(file => !file.textData && !names.has(file.name)), ...fromRom];
    }
    assertAssets(root, sources, extractedPath, extractCommand);

    const { romData } = await new RomWriter(root).repack(sources);
    await saveFileAsBinary(outPath, romData);

    const sha1 = createHash('sha1').update(romData).digest('hex');
    const expectedSha1 = createHash('sha1').update(original).digest('hex');
    let differing = Math.abs(original.length - romData.length);
    for (let i = 0; i < Math.min(original.length, romData.length); i++) if (original[i] !== romData[i]) differing++;

    const passed = sha1 === expectedSha1;
    console.log(`ROM: ${resolve(outPath)}`);
    console.log(`SHA-1: ${sha1}`);
    console.log(`Original: ${expectedSha1} (${resolve(romPath)})`);
    console.log(passed ? 'PASS: byte-identical to the original ROM'
        : `FAIL: ${differing} bytes differ from the original ROM (size ${romData.length}, original ${original.length})`);
    return { passed, sha1, expectedSha1, differing, outPath };
}

/** The files an extract does not have in exact form: all asm, and the files `byteExactModule` takes with their header */
function readExactSources(rom: Uint8Array, reading: DbRoot, root: DbRoot): ChunkFile[] {
    const reader = new BlockReader(rom, reading);
    const chunks = reader.analyzeAndResolve();
    const writer = new BlockWriter(reader);
    const sources: ChunkFile[] = [];
    for (const chunk of chunks) {
        if (!chunk.parts?.length && chunk.type.name !== RAW_FILE_TYPE) continue;
        const source = new ChunkFile(root.fileTypes[chunk.type.name], chunk.name);
        if (chunk.parts?.length) source.textData = writer.generateAsm(chunk);
        else source.rawData = chunk.rawData;
        source.size = source.textData?.length ?? source.rawData?.length ?? 0;
        DbRootUtils.placeSource(root, source);
        source.packedData = chunk.packedData;
        sources.push(source);
    }
    return sources;
}

/** An older extract can lack filler or packed files. The ROM would then differ without a hint at the cause. */
function assertAssets(root: DbRoot, sources: ChunkFile[], extractedPath: string, extractCommand: string): void {
    const byName = new Map(sources.map(file => [file.name, file]));
    const missing: string[] = [];
    for (const file of root.files) {
        const source = byName.get(file.name);
        if (!source) missing.push(file.name);
        else if (root.config.keepPacked && !root.config.uncompress && source.compressed && !source.packedData) missing.push(`${file.name} (packed)`);
    }
    if (!missing.length) return;
    const more = missing.length > 5 ? ` and ${missing.length - 5} more` : '';
    throw new Error(`${extractedPath} lacks ${missing.slice(0, 5).join(', ')}${more}; run ${extractCommand}`);
}

/**
 * A copy of the mapping for the byte-exact test only. `extracted/` is written for reading and editing, and some of what
 * makes it readable cannot give the original bytes back: dictionary words in text are expanded, transforms
 * change code, shared bytes are written once per owner. The copy leaves those steps out, so the test checks where
 * everything is and how it is encoded. The mapping itself and `extracted/` stay as they are.
 */
export function byteExactModule(source: DbGameRomModule, options: ByteExactOptions = {}): DbGameRomModule {
    const module: any = { ...source, transforms: {} };
    module.rewrites = Object.fromEntries(Object.entries(source.rewrites ?? {}).filter(([from]) => !options.dropRewrites?.includes(Number(from))));

    // Labels that stand for a changed value (`#$8000`), not for a name
    module.labels = Object.fromEntries(Object.entries(source.labels).filter(([, name]) => !String(name).startsWith('#')));

    module.config = { ...source.config, ...options.config };
    module.strings = exactStrings(source.strings);
    module.files = exactFiles(source.files);
    module.fileTypes = { ...source.fileTypes, [RAW_FILE_TYPE]: { extension: 'exact', type: 'Unknown' } };
    module.blocks = exactBlocks(source.blocks, options.rawRanges ?? {}, source.names ?? {});
    return module;
}

/** Keeps dictionary commands, terminators and each glyph's own code visible in the text */
function exactStrings(strings: any): any {
    return Object.fromEntries(Object.entries<any>(strings).map(([name, type]) => {
        const { dictionaries, terminator, greedyTerminator, ...rest } = type;
        const commands = { ...type.commands };
        const hasCommand = (id: number) => Object.values<any>(commands).some(command => command.id === id);
        for (const dictionary of Object.values<any>(dictionaries ?? {})) {
            if (dictionary.command !== undefined && !hasCommand(dictionary.command)) {
                commands[dictionary.commandName ?? `DICT${dictionary.command}`] = { id: dictionary.command, types: ['Byte'] };
            }
        }
        if (terminator !== undefined && !hasCommand(terminator)) commands.EOS = { id: terminator, types: [], halt: true };

        // A character that several codes share gets a private one for each code after the first
        const seen = new Set<string>();
        let spare = 0xE000;
        const layers = (type.layers ?? []).map((layer: any) => ({
            ...layer,
            map: layer.map.map((char: string | null) => {
                if (char == null) return char;
                if (seen.has(char)) return String.fromCharCode(spare++);
                seen.add(char);
                return char;
            }),
        }));
        return [name, { ...rest, layers, commands }];
    }));
}

/** `compressed: false` files get a new size header on rebuild: take them with the header they have */
function exactFiles(files: any): any {
    return mapScenes(files, (file: any) => {
        if (file.compressed !== false) return file;
        const { compressed, ...rest } = file;
        return { ...rest, type: RAW_FILE_TYPE };
    });
}

function exactBlocks(source: any, rawRanges: Record<string, RawRange[]>, names: Record<number, string>): any {
    const blocks = mapGroup(source, (block: any, name: string) => {
        const { postProcess, ...copy } = block;
        if (rawRanges[name]) return splitRaw(name, copy, rawRanges[name], names);
        return copy.parts ? { ...copy, parts: { ...copy.parts } } : copy;
    });

    // Bytes that belong to several blocks are written once, by the block that holds them first
    const parts: { group: string; block: string; part?: string; start: number; end: number }[] = [];
    for (const [group, members] of Object.entries<any>(blocks)) {
        for (const [block, data] of Object.entries<any>(members)) {
            if (!data.parts) parts.push({ group, block, start: data.start, end: data.end });
            else for (const [part, range] of Object.entries<any>(data.parts)) parts.push({ group, block, part, start: range.start, end: range.end });
        }
    }
    parts.sort((a, b) => a.start - b.start || b.end - a.end);
    let end = 0;
    for (const item of parts) {
        if (item.end <= end) {
            const members = blocks[item.group];
            if (item.part !== undefined) delete members[item.block].parts[item.part];
            if (item.part === undefined || !Object.keys(members[item.block].parts).length) delete members[item.block];
        }
        end = Math.max(end, item.end);
    }
    return blocks;
}

/** Splits a one-part block around ranges kept as bytes. Only the first part has the pointer table of an `&` type. */
function splitRaw(name: string, block: any, ranges: RawRange[], names: Record<number, string>): any {
    const { start, end, type, ...rest } = block;
    if (block.parts || start === undefined) throw new Error(`rawRanges: ${name} has to be a block of one part`);
    const label = (at: number) => names[at] ?? (at === start ? name : `${name}_${at.toString(16).toUpperCase().padStart(6, '0')}`);
    const parts: Record<string, unknown> = {};
    let next: string = type;
    const typed = (from: number, to: number) => {
        if (to > from) parts[label(from)] = { start: from, end: to, type: next };
    };
    let at = start;
    for (const [from, to, after] of ranges) {
        typed(at, from);
        parts[label(from)] = { start: from, end: to, type: 'Byte' };
        at = to;
        next = after ?? type.replace(/^&/, '');
    }
    typed(at, end);
    return { ...rest, parts };
}

function mapGroup(groups: any, change: (item: any, name: string) => any): any {
    return Object.fromEntries(Object.entries<any>(groups).map(([group, items]) =>
        [group, Object.fromEntries(Object.entries<any>(items).map(([name, item]) => [name, change(item, name)]))]));
}

function mapScenes(groups: any, change: (item: any, name: string) => any): any {
    return Object.fromEntries(Object.entries<any>(groups).map(([group, scenes]) => [group, mapGroup(scenes, change)]));
}
