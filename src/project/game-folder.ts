/**
 * Game folders (format version 1): a game as data, loaded without a `src/index.ts` of its own.
 *
 *   game.json                    id, format, version, regions
 *   regions/<region>/*.json      the mapping of one ROM (`REGION_FILES`), names/*.json, byteExact.json, aliases.json
 *   notes/<region>/<kind>/*.json blockNotes, partNotes, comments
 *   patches/<region>/            assembly and files applied by a normal rebuild
 *   types/                       code for value types only this game uses, declared as `code` in game.json
 *
 * `gameModuleFromFiles` does the merging and reads nothing from disk; `loadGameFolder` reads the files for it.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DbGameRomModule, DbMemberType } from '../database/modules';
import type { ByteExactOptions } from './byte-exact';
import { CORE_VERSION } from '../version';
import addressingModes from '../../snes/addressingModes.json' with { type: 'json' };
import vectors from '../../snes/vectors.json' with { type: 'json' };
import headers from '../../snes/headers.json' with { type: 'json' };

/** The format version this core reads. Draft: it may still change without a new number until it is frozen. */
export const GAME_FORMAT = 1;

export interface GameRegion {
    /** SHA-1 of the original ROM, without a copier header */
    sha1: string;
    title?: string;
    /** Region whose shared files this one builds on */
    extends?: string;
    /** Shared files that are not taken from the region in `extends` */
    own?: string[];
    /** The mapping is not expected to pass the byte-exact test yet */
    unfinished?: boolean;
}

export interface GameManifest {
    format: number;
    id: string;
    title: string;
    version: string;
    /** Oldest gaia-core that reads this folder */
    minCore?: string;
    regions: Record<string, GameRegion>;
    /** Module in `types/` whose default export gives the member types of a region. Loading it runs code. */
    code?: string;
    credits: { name: string; role?: string; url?: string }[];
}

/** aliases.json: version → old name → new name. `unreleased` holds the renames since the last version. */
export type GameAliases = Record<string, Record<string, string>>;

export interface Game {
    manifest: GameManifest;
    region: string;
    module: DbGameRomModule;
    /** `mapping` of the byte-exact test, when the region has a byteExact.json */
    byteExact?: ByteExactOptions;
    aliases: GameAliases;
}

export interface LoadedGame extends Game {
    /** Absolute path of the game folder */
    folder: string;
    /** Patches of the region, undefined when it has none */
    patchesDir?: string;
}

export interface GameLoadOptions {
    /**
     * Run the module that game.json names as `code`. Without it, a game that has one is refused. For a folder the user
     * works on or installed, pass true; a program that opens folders from others should ask first.
     */
    allowCode?: boolean;
}

/** File name → module property. A region takes the shared ones from the region it extends, entry by entry. */
const SHARED_FILES = {
    config: 'config', structs: 'structs', stringTypes: 'strings', fileTypes: 'fileTypes',
    groups: 'groups', mnemonics: 'mnemonics', copdef: 'copdef',
} as const;
/** Tied to the addresses or labels of one ROM: never taken from another region */
const OWN_FILES = {
    blocks: 'blocks', files: 'files', labels: 'labels', overrides: 'overrides',
    rewrites: 'rewrites', types: 'types', transforms: 'transforms',
} as const;
const REGION_FILES = new Set([...Object.keys(SHARED_FILES), ...Object.keys(OWN_FILES), 'byteExact', 'aliases']);
/** Notes on a block or label go by its name, so a region takes them over; comments go by address and stay with their ROM */
const NAMED_NOTES = ['blockNotes', 'partNotes'] as const;
/** A name the extractor made from an address (`code_0080DF`): the same name in another ROM is something else */
const ADDRESS_NAME = /_[0-9A-F]{6}$/;

/** config.json values that name labels or addresses of one ROM. They stay with it like the files of `OWN_FILES`. */
const ROM_BOUND_CONFIG = /^(native|emulation|vector)[A-Z]|^(entryPoints|allowCrossBank)$/;

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Checks what loading depends on. The JSON schema of the games repository checks the rest. */
export function parseGameManifest(value: unknown): GameManifest {
    if (!isObject(value)) throw new Error('game.json must hold an object');
    const fail = (message: string): never => { throw new Error(`game.json: ${message}`); };
    if (value.format !== GAME_FORMAT) fail(`format ${JSON.stringify(value.format)} is not supported (this core reads format ${GAME_FORMAT})`);
    if (typeof value.id !== 'string' || !NAME.test(value.id)) fail('id must be lower-case letters, digits and hyphens');
    if (typeof value.version !== 'string') fail('version is missing');
    if (value.minCore !== undefined) {
        if (typeof value.minCore !== 'string' || !/^\d+\.\d+\.\d+$/.test(value.minCore)) fail('minCore must be a version such as "1.0.16"');
        if (compareVersions(value.minCore, CORE_VERSION) > 0) fail(`needs @gaialabs/core ${value.minCore} or later, this is ${CORE_VERSION}`);
    }
    if (!isObject(value.regions) || !Object.keys(value.regions).length) fail('regions is missing');
    for (const [name, region] of Object.entries<any>(value.regions)) {
        if (!NAME.test(name)) fail(`region name '${name}' must be lower-case letters, digits and hyphens`);
        if (!isObject(region) || !/^[0-9a-f]{40}$/.test(region.sha1)) fail(`region '${name}' needs the SHA-1 of its ROM, in lower case`);
        if (region.extends !== undefined && !Object.hasOwn(value.regions, region.extends)) fail(`region '${name}' extends '${region.extends}', which is not a region`);
        if (region.own !== undefined) {
            if (region.extends === undefined) fail(`region '${name}' has 'own' but extends nothing`);
            if (!Array.isArray(region.own)) fail(`region '${name}': own must be a list`);
            for (const file of region.own) if (!Object.hasOwn(SHARED_FILES, file)) fail(`region '${name}': own lists '${file}', which is not one of ${Object.keys(SHARED_FILES).join(', ')}`);
        }
    }
    if (value.code !== undefined && (typeof value.code !== 'string' || !/^types\/[\w-]+(\/[\w-]+)*\.mjs$/.test(value.code))) fail('code must be an .mjs file in types/');
    return value as unknown as GameManifest;
}

function compareVersions(a: string, b: string): number {
    const [x, y] = [a, b].map(v => v.split('-')[0].split('.').map(Number));
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
}

/** The region itself, then the one it extends, and so on */
function regionChain(manifest: GameManifest, region: string): string[] {
    if (!Object.hasOwn(manifest.regions, region)) throw new Error(`${manifest.id} has no region '${region}' (it has ${Object.keys(manifest.regions).join(', ')})`);
    const chain: string[] = [];
    for (let at: string | undefined = region; at !== undefined; at = manifest.regions[at].extends) {
        if (chain.includes(at)) throw new Error(`game.json: regions extend each other in a circle: ${[...chain, at].join(' -> ')}`);
        chain.push(at);
    }
    return chain;
}

/**
 * The game as the engine takes it, from the parsed JSON files of a game folder by path (`regions/eu/blocks.json`).
 * Needs game.json and the files of the region and of those it extends; ignores the others.
 */
export function gameModuleFromFiles(files: Record<string, unknown>, region: string, memberTypes?: Record<string, DbMemberType>): Game {
    const manifest = parseGameManifest(files['game.json']);
    const chain = regionChain(manifest, region);

    for (const name of chain) {
        const prefix = `regions/${name}/`;
        for (const path of Object.keys(files)) {
            if (!path.startsWith(prefix)) continue;
            const file = path.slice(prefix.length).replace(/\.json$/, '');
            if (!REGION_FILES.has(file) && !/^names\/[^/]+$/.test(file)) throw new Error(`${path} is not a file of format ${GAME_FORMAT}`);
        }
    }

    const read = (path: string): Record<string, any> => {
        const value = files[path] ?? {};
        if (!isObject(value)) throw new Error(`${path} must hold an object`);
        return value;
    };
    /** All files of a folder as one; a key may be in one of them only */
    const merge = (folder: string): Record<string, string> => {
        const merged: Record<string, string> = {}, owner: Record<string, string> = {};
        for (const path of Object.keys(files).filter(p => p.startsWith(`${folder}/`)).sort()) {
            for (const [key, value] of Object.entries(read(path))) {
                if (Object.hasOwn(owner, key)) throw new Error(`${path}: ${key} is also in ${owner[key]}`);
                owner[key] = path;
                merged[key] = value;
            }
        }
        return merged;
    };
    const shared = (file: string, at = 0): Record<string, any> => {
        const name = chain[at];
        const own = read(`regions/${name}/${file}.json`);
        if (at + 1 === chain.length || manifest.regions[name].own?.includes(file)) return own;
        let base = shared(file, at + 1);
        if (file === 'config') base = Object.fromEntries(Object.entries(base).filter(([key]) => !ROM_BOUND_CONFIG.test(key)));
        return { ...base, ...own };
    };

    const module: any = { addrModes: addressingModes, headers, names: merge(`regions/${region}/names`) };
    for (const [file, property] of Object.entries(SHARED_FILES)) module[property] = shared(file);
    for (const [file, property] of Object.entries(OWN_FILES)) module[property] = read(`regions/${region}/${file}.json`);
    module.comments = merge(`notes/${region}/comments`);
    for (const kind of NAMED_NOTES) {
        const taken = chain.slice(1).reverse().flatMap(name => Object.entries(merge(`notes/${name}/${kind}`)));
        module[kind] = { ...Object.fromEntries(taken.filter(([name]) => !ADDRESS_NAME.test(name))), ...merge(`notes/${region}/${kind}`) };
    }
    module.mnemonics = { ...vectors, ...module.mnemonics };
    if (memberTypes) module.memberTypes = memberTypes;
    if (module.config.memoryMode !== 'Lo' && module.config.memoryMode !== 'Hi') throw new Error(`regions/${region}/config.json: memoryMode must be "Lo" or "Hi"`);

    const byteExact = files[`regions/${region}/byteExact.json`] as ByteExactOptions | undefined;
    return { manifest, region, module, byteExact, aliases: read(`regions/${region}/aliases.json`) };
}

function readJson(path: string): unknown {
    try {
        return JSON.parse(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''));
    } catch (error) {
        throw new Error(`${path}: ${(error as Error).message}`);
    }
}

export function readGameManifest(folder: string): GameManifest {
    const path = join(folder, 'game.json');
    if (!existsSync(path)) throw new Error(`${resolve(folder)} is not a game folder: it has no game.json`);
    return parseGameManifest(readJson(path));
}

/** Loads one region of a game folder. */
export async function loadGameFolder(folder: string, region: string, options: GameLoadOptions = {}): Promise<LoadedGame> {
    folder = resolve(folder);
    const manifest = readGameManifest(folder);
    const files: Record<string, unknown> = { 'game.json': manifest };
    const collect = (dir: string) => {
        const abs = join(folder, dir);
        if (!existsSync(abs)) return;
        for (const entry of readdirSync(abs, { withFileTypes: true })) {
            const path = `${dir}/${entry.name}`;
            if (entry.isDirectory()) collect(path);
            else if (entry.name.endsWith('.json')) files[path] = readJson(join(folder, path));
        }
    };
    for (const name of regionChain(manifest, region)) {
        if (!existsSync(join(folder, 'regions', name))) throw new Error(`${folder} has no folder regions/${name}`);
        collect(`regions/${name}`);
        for (const kind of NAMED_NOTES) collect(`notes/${name}/${kind}`);
    }
    collect(`notes/${region}/comments`);

    let memberTypes: Record<string, DbMemberType> | undefined;
    if (manifest.code !== undefined) {
        if (!options.allowCode) throw new Error(`${manifest.id} contains code (${manifest.code}) that loading it would run; pass allowCode if you trust this folder`);
        const code = await import(pathToFileURL(join(folder, manifest.code)).href);
        if (typeof code.default !== 'function') throw new Error(`${manifest.code} must export a default function: (region) => member types`);
        memberTypes = await code.default(region);
    }

    const patchesDir = join(folder, 'patches', region);
    return { ...gameModuleFromFiles(files, region, memberTypes), folder, patchesDir: existsSync(patchesDir) ? patchesDir : undefined };
}

export interface GameWorkspace {
    /** The games repository, or the game folder itself when it stands alone */
    root: string;
    /** `<root>/local/<id>`, or `<GAIA_LOCAL>/<id>` */
    localDir: string;
    extractedDir: string;
    rebuiltDir: string;
    /** Environment variable with the path of the ROM, such as `TERRANIGMA_EU_ROM` */
    romVariable: string;
}

/** Where the work on a region goes that is never part of the game folder. */
export function gameWorkspace(folder: string, region: string, env: Record<string, string | undefined> = process.env): GameWorkspace {
    folder = resolve(folder);
    const { id } = readGameManifest(folder);
    const root = basename(dirname(folder)) === 'games' ? dirname(dirname(folder)) : folder;
    const localDir = join(env.GAIA_LOCAL ? resolve(root, env.GAIA_LOCAL) : join(root, 'local'), id);
    if ((localDir + sep).startsWith(folder + sep) && root !== folder) throw new Error(`GAIA_LOCAL must not lead into the game folder ${folder}`);
    return {
        root, localDir,
        extractedDir: join(localDir, 'extracted', region),
        rebuiltDir: join(localDir, 'rebuilt', region),
        romVariable: `${id}_${region}_ROM`.toUpperCase().replaceAll('-', '_'),
    };
}
