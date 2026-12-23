import { DbAddressingMode, DbStringType, CopDef, DbConfig, DbStruct, DbBlock, DbGroup, DbTransform, DbFile, DbFileType, DbHeader } from ".";
import { PackageFileEntry } from "../static/types";

/**
 * The calculation behind the 3-byte `OddLocation` pointers (`!label`) of one game, supplied by its baserom module.
 * `position` is the ROM location of the first byte of the pointer; `value` its three bytes, little endian.
 */
export interface OddLocationCodec {
    /** The ROM location a pointer leads to */
    decode(value: number, position: number): number
    /**
     * The pointer to a ROM location. Only used with `pinnedLayout`; other rebuilds write the plain location, for a
     * loader that is patched to read it. Throws if the game cannot reach the location from there.
     */
    encode(location: number, position: number): number
}

export interface DbGameRomModule {
    projectFiles?: PackageFileEntry[]
    baseRomFiles?: PackageFileEntry[]
    mnemonics: Record<number, string>
    overrides: Record<number, Record<string, number>>
    rewrites: Record<string, number>
    blocks: Record<string, Record<string, Partial<DbBlock>>>
    files: Record<string, Record<string, Record<string, Partial<DbFile>>>>
    config: DbConfig
    labels: Record<number, string>
    structs: Record<string, DbStruct>
    copdef: Record<string, Partial<CopDef>>
    strings: Record<string, Partial<DbStringType>>
    transforms: Record<string, Partial<DbTransform>[]>
    addrModes: Record<string, Partial<DbAddressingMode>>
    headers: Partial<DbHeader>[]
    groups: Record<string, Partial<DbGroup>>
    fileTypes: Record<string, Partial<DbFileType>>
    names?: Record<number, string>
    types?: Record<number, string>
    comments?: Record<number, string>
    blockNotes?: Record<string, string>
    partNotes?: Record<string, string>
    /** How `OddLocation` pointers are read and, in pinned builds, written */
    oddLocation?: OddLocationCodec
}
