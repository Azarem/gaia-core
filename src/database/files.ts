import { BinType } from '../types/resources';
import { splitSize } from '../rom/halves';

/** A table of offsets in a file of a package; the offsets are 32-bit and count from the start of that file. */
export interface DbOffsetTable {
  /** Position of the first entry in the file (default 0). */
  start?: number;
  count: number;
  /** Bytes from one entry to the next; the offset is at the start of an entry. */
  stride: number;
  /** Position, in an entry, of the 16-bit size of the file the offset points at. */
  size?: number;
  bigEndian?: boolean;
}

export class DbFile {
  //public id?: string;
  public name: string;
  public type: string;
  public start: number;
  public end: number;
  public compressed?: boolean;
  /** Algorithm of this file, in place of the one of its type. */
  public compression?: string;
  public upper?: boolean;
  public group?: string;
  public scene?: string;
  public base?: number;
  public struct?: string;
  /** Opt-in: the file may span a 32 KB page boundary when it is placed at its original location (pinnedLayout). */
  public crossPage?: boolean;
  /** Opt-in: the file keeps to one half of a HiROM bank and goes on in the same half of the next bank. */
  public split?: boolean;
  /** Opt-in: files with the same package name stay together, in their original order (pinnedLayout). */
  public package?: string;
  /** Offsets to files of the same package, recalculated on rebuild. */
  public offsetTable?: DbOffsetTable;

  constructor(data: Partial<DbFile>) {
    if(!data.name) throw new Error('Name is required');
    if(!data.type) throw new Error('Type is required');
    if(typeof data.start !== 'number') throw new Error('Start is required');
    if(typeof data.end !== 'number') throw new Error('End is required');

    this.name = data.name;
    this.type = data.type;
    this.start = data.start;
    this.end = data.end;
    this.compressed = data.compressed ?? undefined;
    this.compression = data.compression ?? undefined;
    this.upper = data.upper ?? undefined;
    this.group = data.group || undefined;
    this.scene = data.scene || undefined;
    this.base = data.base ?? undefined;
    this.struct = data.struct ?? undefined;
    this.crossPage = data.crossPage ?? undefined;
    this.split = data.split ?? undefined;
    this.package = data.package ?? undefined;
    this.offsetTable = data.offsetTable ?? undefined;
    if (this.offsetTable && !this.package) throw new Error(`File ${data.name}: offsetTable needs a package`);
  }

  /** Size in the ROM. */
  public get size(): number {
    return this.split ? splitSize(this.start, this.end) : this.end - this.start;
  }

  public contains(location: number): boolean {
    return this.start <= location && location < this.end && (!this.split || ((location ^ this.start) & 0x8000) === 0);
  }
} 

export class DbFileType {
  public name: string;
  public extension: string;
  public type: string;
  public isPatch: boolean;
  public isBlock: boolean;
  public header: number;
  public compressed?: boolean;
  /** Algorithm of this file type, in place of config.compression. */
  public compression?: string;
  public struct?: string;
  public base?: number;
  public upper?: boolean;
  /** Opt-in: files of this type are rebuilt only with pinnedLayout and left out of other rebuilds, such as filler that holds unused space at its original location. */
  public pinnedOnly?: boolean;

  constructor(data: Partial<DbFileType>) {
    if(!data.name) throw new Error('Name is required');
    if(!data.extension) throw new Error('Extension is required');
    if(!data.type) throw new Error('Type is required');

    this.name = data.name;
    this.extension = data.extension;
    this.type = data.type;
    this.isPatch = data.isPatch ?? false;
    this.isBlock = data.isBlock ?? false;
    this.header = data.header ?? 0;
    this.compressed = data.compressed ?? undefined;
    this.compression = data.compression ?? undefined;
    this.struct = data.struct ?? undefined;
    this.base = data.base ?? undefined;
    this.upper = data.upper ?? undefined;
    this.pinnedOnly = data.pinnedOnly ?? undefined;
  }
}