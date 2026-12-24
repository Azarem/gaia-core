import { ChunkFile } from "./files";
import { CopDef } from "../database/cop";
import { OpCode } from "../database/opcode";


/**
 * Represents a single assembly operation/instruction
 */
export class Op extends OpCode {
  public location: number;
  public operands: unknown[];
  public size: number;
  public copDef?: CopDef;

  constructor(
    code: OpCode,
    location: number = 0,
    operands: unknown[] = [],
    size: number = 1
  ) {
    super(code.code, code.mnem, code.mode);
    this.code = code.code;
    this.location = location;
    this.operands = operands;
    this.size = size;
  }
}

/** What the rebuild needs of a module member type (`DbMemberType`) */
export interface ModuleMemberWriter {
  size: number;
  write(target: { location: number; size?: number }, position: number, context: { part: { location: number }; members: (number | { target: number } | undefined)[]; pinned: boolean; memoryMode: import('./addressing').MemoryMapMode; address(location: number): number }): number[];
  encode?(value: number): number[];
}

/** `!label` in a struct member of a module member type (rebuild): the module writes the value */
export class ModuleReference {
  constructor(
    public label: string,
    /** The member type's name */
    public typeName: string,
    public type: ModuleMemberWriter,
    /** The block of the blocks.json part (or the first block of the file) that holds it */
    public part?: AsmBlock,
  ) {}

  get size(): number { return this.type.size; }
}

/**
 * Represents a block of assembly code or data
 */
export class AsmBlock {
  public label?: string;
  public location: number;
  public size: number;
  //public isString: boolean;
  public objList: any[];
  public structName?: string;
  public includes?: Set<{block: ChunkFile, part: AsmBlock}>;
  public file: ChunkFile;
  /** The block's list was closed with `]!`: it has no delimiter of its own (rebuild only) */
  public openList?: boolean;
  /** D register for direct page names (extraction only); undefined: direct page operands are not named */
  public direct?: number;
  /** Base of the slot in X or Y for indexed direct page names (extraction only) */
  public index?: number;
  /** Base of the slot in Y (extraction only); undefined: the same as index */
  public indexY?: number;

  constructor(
    file: ChunkFile,
    location: number = 0,
    size: number = 0,
    label?: string,
    structName?: string,
    //isString: boolean = false,
    //bank?: number
  ) {
    this.file = file;
    this.label = label;
    this.location = location;
    this.size = size;
    //this.isString = isString;
    this.objList = [];
    this.structName = structName;
    this.includes = new Set();
  }
} 

/**
 * Database part utilities
 */
export class AsmBlockUtils {
  /**
   * Check if a location is inside this part
   */
  static isInside(part: AsmBlock, location: number): boolean {
    return location >= part.location && location < (part.location + part.size);
  }

  /**
   * Check if a location is outside this part
   */
  static isOutside(part: AsmBlock, location: number): boolean {
    return location < part.location || location >= (part.location + part.size);
  }
} 