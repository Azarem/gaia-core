import { BinType } from './resources';
import { AsmBlock, AsmBlockUtils } from './assembly';
import { DbFile, DbFileType } from '../database/files';
import { DbBlock } from '../database/blocks';
import { ICompressionProvider } from './compression';
import { resolveCompression } from '../compression';
import { MemoryMapMode } from './addressing';
import { ReferenceManager } from '../rom/extraction/references';
import { dataRanges } from '../rom/halves';

/**
 * Chunk file for ROM processing
 * Converted from GaiaLib/Types/ChunkFile.cs
 */
export class ChunkFile {
  //id?: string;
  name: string;
  size: number;
  location: number;
  type: DbFileType;
  parts?: AsmBlock[];
  includes?: Set<string>;
  includeLookup?: Record<string, AsmBlock>;
  bank?: number;
  /** Name of the patch that removed the bank of this file with `?NOBANK`. */
  freedBy?: string;
  /** The bank it had before that. */
  freedBank?: number;
  compressed?: boolean;
  /** Algorithm named by files.json or the file type; undefined = config.compression. */
  compression?: string;
  upper?: boolean;
  rawData?: Uint8Array | null;
  /**
   * The file as the ROM stores it, packed, header included (config.keepPacked). Extraction writes it next to the
   * unpacked file as `<name>.<ext>.packed`; the rebuild writes it back instead of packing again while the unpacked
   * data is still what it expands to.
   */
  packedData?: Uint8Array;
  textData?: string;
  transforms?: { key: string; value: string }[];
  postProcess?: string;
  mnemonics: Record<string, string>;
  group?: string;
  scene?: string;
  base?: number;
  referenceManager?: ReferenceManager;
  isFile: boolean;
  struct?: string;
  /** Location and size in the original ROM (files.json start/end, or a block's first part start/last part end); used by pinnedLayout. */
  originalLocation?: number;
  originalSize?: number;
  /**
   * A block whose parts came from separate places in the original ROM: each run of adjacent parts, with the name of
   * its first part. With pinnedLayout the block is placed as one piece per run, so that each run keeps its place.
   */
  originalRuns?: { start: number; end: number; label?: string }[];
  /** From files.json: the file may span a 32 KB page boundary at its original location. */
  crossPage?: boolean;
  /** From files.json: the file goes on in the same half of the next bank; its rawData is the joined data. */
  split?: boolean;
  /** From files.json: the chain of records it belongs to (`DbFile.chain`) */
  chain?: string;
  /** Rebuild: the folder the source file was read from, with `/` separators. A file that files.json does not list
   * joins the chain of the folder it sits in (see RomLayout). */
  folder?: string;

  constructor(type: DbFileType, name: string, size: number = 0, location: number = 0) {
    this.type = type;
    this.name = name;
    this.size = size;
    this.location = location;
    this.mnemonics = {};
    this.compressed = type.compressed;
    this.compression = type.compression;
    this.isFile = !type.isBlock;
    this.struct = type.struct ?? undefined;
    this.base = type.base ?? undefined;
    this.upper = type.upper ?? undefined;
  }
  
  public enrichWithRawDataFromDbFile(file: DbFile, rom: Uint8Array, compression: ICompressionProvider | undefined): void {
    this.upper = file.upper ?? this.type.upper ?? this.upper;
    this.size = file.size;
    this.location = file.start;
    this.base = file.base ?? this.type.base ?? this.base;
    this.group = file.group ?? this.group;
    this.scene = file.scene ?? this.scene;
    this.compressed = file.compressed ?? this.type.compressed ?? this.compressed;
    this.compression = file.compression ?? this.type.compression ?? this.compression;
    this.struct = file.struct ?? this.type.struct ?? this.struct;
    this.isFile = true;

    let start = this.location;
    if (file.split) {
      // join the pieces, then read the file from the start of the joined data
      const joined = new Uint8Array(this.size);
      let at = 0;
      for (const [from, to] of dataRanges(start, this.size, true)) {
        joined.set(rom.subarray(from, to), at);
        at += to - from;
      }
      rom = joined;
      start = 0;
    }
    let header: Uint8Array | null = null;
    const fileType = this.type;
    const packedStart = start;

    if(this.struct && !this.compressed) {
      const newPart = new AsmBlock(this, this.location, this.size, this.name, this.struct);
      this.parts = [newPart];
      return;
    }

    let length = this.size;
    if(fileType.header > 0) {
      header = new Uint8Array(rom.slice(start, start + fileType.header));
      start += fileType.header;
    } else if (fileType.header < 0) {
      // a size word the rebuild writes again: the file holds only the data after it
      start -= fileType.header;
      length += fileType.header;
    }
    let fileData: Uint8Array;
    const provider = this.compressed === true ? resolveCompression(this.compression, compression) : undefined;
    if (provider) {
      this.packedData = rom.slice(packedStart, packedStart + this.size);
      const expanded = provider.expand(rom, start, length);
      fileData = combineHeader(expanded, 0, expanded.length, header, fileType.type as BinType);
    } else {
      if (this.compressed !== undefined) {
        start += 2; length -= 2; // skip zero-compression header
      }
      fileData = combineHeader(rom, start, length, header, fileType.type as BinType);
    }
    
    this.rawData = fileData;
    this.size = fileData.length;
  }
  
  public enrichWithAsmBlocksFromDbBlock(block: DbBlock, memoryMode: MemoryMapMode, directPage?: number): void {
    // Create assembly ChunkFile
    //const chunkFile = new ChunkFile(fileType, undefined, block.name);
    //chunkFile.id = block.id;
    this.group = block.group;
    this.scene = block.scene;
    this.base = block.base;
    this.isFile = false;
    
    // Enrich with AsmBlock parts
    this.parts = [];
    this.size = 0;
    if(!block.parts?.length) {
      throw new Error(`Block ${block.name} has no parts`);
    }
    this.location = block.parts[0].start;
    this.upper = (this.location & 0x8000) !== 0;
    this.bank = block.movable ? undefined : (memoryMode === MemoryMapMode.Lo ? this.location >> 15 : this.location >> 16);
    this.transforms = block.transforms;
    this.postProcess = block.postProcess;
    
    for (const part of block.parts) {
      const asmBlock = new AsmBlock(
        this,
        part.start,
        part.end - part.start,
        part.name,
        part.type
        //false // isString will be determined during processing
        //part.bank
      );
      asmBlock.direct = part.direct ?? block.direct ?? directPage;
      asmBlock.index = part.index ?? block.index;
      asmBlock.indexY = part.indexY ?? block.indexY;
      this.size += asmBlock.size;
      this.parts.push(asmBlock);
    }
  }

}



export function combineHeader(
  data: Uint8Array,
  position: number,
  length: number,
  header: Uint8Array | null,
  type: BinType
): Uint8Array {
  // A palette keeps its ROM size. It used to be padded to 0x200 bytes so YY-CHR could open it, which made the
  // rebuild of a short palette grow. TODO: YY-CHR compatibility belongs in an export step or a Gaia viewer.
  void type;
  const result = new Uint8Array(length + (header ? header.length : 0));
  let offset = 0;
  if (header) { result.set(header, offset); offset += header.length; }
  result.set(data.slice(position, position + length), offset);
  return result;
}



/**
 * Chunk file utilities
 */
export class ChunkFileUtils {
  /**
   * Rebase blocks to a new location
   */
  static rebase(chunkFile: ChunkFile, newLocation?: number): void {
    if (newLocation !== undefined) {
      chunkFile.location = newLocation;
    }

    if (!chunkFile.parts) {
      return;
    }

    let loc = chunkFile.location;
    for (let x = 0; x < chunkFile.parts.length; x++) {
      const block = chunkFile.parts[x];
      if (x > 0 && !block.label) {
        break;
      }
      block.location = loc;
      loc += block.size || 0;
    }
  }

  /**
   * Calculate the total size of all blocks
   */
  static calculateSize(chunkFile: ChunkFile): number {
    let size = 0;
    if (chunkFile.rawData) {
      size = chunkFile.rawData.length;
      if (chunkFile.type.header === -2 || chunkFile.compressed === false) size += 2;
    } else if(chunkFile.parts) {
      for (let x = 0; x < chunkFile.parts.length; x++) {
        const block = chunkFile.parts[x];
        if (x > 0 && !block.label) break;
        size += block.size || 0;
      }
    }
    
    chunkFile.size = size;
    return size;
  }

    /**
   * Check if a location is outside this block and return the part (matches C# IsOutside)
   * Returns [isOutside, part] where part is the part containing the location
   */
  static isOutsideWithPart(root: ChunkFile[], block: ChunkFile, location: number): [boolean, ChunkFile | null, AsmBlock | null] {
    const [isInside, part] = this.isInsideWithPart(block, location);
    if (isInside) {
      return [false, block, part];
    }

    // Find chunk this reference belongs to
    for (const otherBlock of root) {
      if (otherBlock !== block && !otherBlock.struct) {
        const [otherIsInside, otherPart] = this.isInsideWithPart(otherBlock, location);
        if (otherIsInside) {
          return [true, otherBlock, otherPart];
        }
      }
    }

    return [true, null, null];
  }

  /**
   * Check if a location is inside this block and return the part (matches C# IsInside)
   * Returns [isInside, part] where part is the part containing the location
   */
  static isInsideWithPart(block: ChunkFile, location: number): [boolean, AsmBlock | null] {
    for (const part of block?.parts || []) {
      if (AsmBlockUtils.isInside(part, location)) {
        return [true, part];
      }
    }
    return [false, null];
  }

  /**
   * Check if a location is outside this block (shorthand version)
   */
  static isOutside(block: ChunkFile, location: number): boolean {
    return !this.isInside(block, location);
  }

  /**
   * Check if a location is inside this block (shorthand version)
   */
  static isInside(block: ChunkFile, location: number): boolean {
    for (const part of block?.parts || []) {
      if (AsmBlockUtils.isInside(part, location)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get all included blocks
   */
  static getIncludes(chunkFile: ChunkFile): ChunkFile[] {
    if(!chunkFile.parts) return [];
    const includes: ChunkFile[] = [];
    const seen = new Set<ChunkFile>();

    for (const part of chunkFile.parts) {
      if (part?.includes) {
        for (const includedPart of part.includes) {
          if (!seen.has(includedPart.block)) {
            includes.push(includedPart.block);
            seen.add(includedPart.block);
          }
        }
      }
    }

    return includes;
  }
} 