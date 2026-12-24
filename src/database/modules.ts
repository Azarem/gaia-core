import { DbAddressingMode, DbStringType, CopDef, DbConfig, DbStruct, DbBlock, DbGroup, DbTransform, DbFile, DbFileType, DbHeader } from ".";
import { PackageFileEntry } from "../static/types";
import type { MemoryMapMode } from "../types/addressing";

/** What a module member type knows of the place it reads or writes a value. */
export interface MemberTypeContext {
    /** ROM location of the blocks.json part (or file) that holds the value: a table's start */
    part: { location: number }
    /**
     * Extraction only: the members of the struct read before this one. A number is a plain value, `{ target }` a
     * reference (a pointer member or another module member).
     */
    members: (number | { target: number } | undefined)[]
    /** The rebuild keeps everything at its original location (`pinnedLayout`) */
    pinned: boolean
    memoryMode: MemoryMapMode
    /** The CPU address of a ROM location, as the rebuild writes a 3-byte pointer (memory map, FastROM bank, config.bankMirror) */
    address(location: number): number
}

/**
 * A struct member type supplied by a baserom module, for values a game computes in its own way: a pointer counted in
 * half banks, an offset from a table's start, the size of the data another member points at. In asm a reference
 * through such a member is written `!label`; outside a struct member of a module type, `!` is an error.
 */
export interface DbMemberType {
    /** Bytes the value takes in the ROM */
    size: number
    /** Struct or file type of the data a reference leads to, for extraction (`Binary`) */
    target?: string
    /** Extraction: the ROM location the value refers to (written `!label`), or a plain number */
    read(rom: Uint8Array, position: number, context: MemberTypeContext): number | { target: number }
    /**
     * Rebuild: the bytes, little end first as they go in the ROM, that refer to `target` from `position`. `size` is
     * that of the file or block the label names, undefined for a label inside one. Throws if the game cannot reach it.
     */
    write(target: { location: number; size?: number }, position: number, context: MemberTypeContext): number[]
    /**
     * Rebuild: the bytes of a plain number written in a member of this type (`#$0047`), little end first as they go in
     * the ROM. Without it a number is written little-endian, in `size` bytes.
     */
    encode?(value: number): number[]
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
    /** Struct member types of this game, by name, beside the built-in ones (`Byte`, `Word`, `Address`, ...) */
    memberTypes?: Record<string, DbMemberType>
}
