import { MemberType } from '../types/members';

/**
 * Database string command definition
 * Converted from GaiaLib/Database/DbStringCommand.cs
 */
export class DbStringCommand {
  public id: number;
  public name: string;
  public types: string[];
  public delimiter?: number;
  public halt: boolean;
  public dictionary?: DbStringDictionary;
  public newline: boolean;
  /** Extra operand types picked by the value of the first operand (a sub-command byte), keyed by that value */
  public subTypes?: Record<string, string[]>;

  constructor(data: Partial<DbStringCommand>) {
    if(typeof data.id !== 'number') throw new Error('Id is required');
    if(!data.name) throw new Error('Name is required');

    this.id = data.id;
    this.name = data.name;
    this.types = data.types ?? [];
    this.delimiter = data.delimiter ?? undefined;
    this.halt = data.halt ?? false;
    this.dictionary = data.dictionary ?? undefined;
    this.newline = data.newline ?? false;
    this.subTypes = data.subTypes ?? undefined;
  }

  /** The operand types of this command, with the sub-command's own operands when the first operand picks some */
  public typesFor(sub: number | undefined): string[] {
    const extra = sub !== undefined ? this.subTypes?.[sub.toString()] : undefined;
    return extra ? [...this.types, ...extra] : this.types;
  }

  /** The size in bytes of this command's operands, or undefined when one (Binary) runs to its own delimiter */
  public operandSize(sub: number | undefined): number | undefined {
    let size = 0;
    for (const t of this.typesFor(sub)) {
      switch (t) {
        case MemberType.Byte: size += 1; break;
        case MemberType.Word: case MemberType.Offset: size += 2; break;
        case MemberType.Address: case MemberType.Location: size += 3; break;
        default: return undefined;
      }
    }
    return size;
  }
}

/**
 * Database string layer definition
 * Converted from GaiaLib/Database/DbStringLayer.cs
 */
export interface DbStringLayer {
  base?: number;
  range?: number;
  on?: number;
  shiftBit?: number;
  map: string[];
}

export class DbStringDictionary {
  public base?: number;
  //public range: number;
  public command?: number;
  public commandName?: string;
  public name: string;
  //public suffix: string;
  public entries: string[];

  constructor(data: Partial<DbStringDictionary>) {
    if(typeof data.command !== 'number' && typeof data.base !== 'number') throw new Error('Command or base is required');
    if(!data.name) throw new Error('Name is required');
    if(!data.entries || data.entries.length === 0) throw new Error('Entries is required');

    this.base = data.base ?? undefined;
    //this.range = data.range ?? 0;
    this.command = data.command ?? undefined;
    this.commandName = data.commandName ?? undefined;
    this.name = data.name;
    this.entries = data.entries;
    //this.suffix = data.suffix ?? '';

    //if(this.base !== undefined) this.range = this.base + this.entries.length;
  }
}

/**
 * Database string type definition
 * Converted from GaiaLib/Database/DbStringType.cs
 */
export class DbStringType {
  public name: string;
  public delimiter: string;
  /** Undefined: strings of this type have no terminator byte; one ends at a halting command or where the next
   *  referenced string (or the part) begins */
  public terminator?: number;
  public commands: Record<string, DbStringCommand>;
  public commandLookup: Record<number, DbStringCommand>;
  public layers: DbStringLayer[];
  public greedyTerminator: boolean;
  public dictionaries: Record<string, DbStringDictionary>;
  public dictionaryLookup: { text: string, id: number }[];
  /**
   * How a rebuild picks the dictionary entries of a string. `longest` (default): the longest entry first, wherever it is
   * in the string, then the next. `leftToRight`: from the start of the string, the longest entry that fits at each place.
   */
  public dictionaryOrder: 'longest' | 'leftToRight';
  public modifiers?: Record<number, Record<string, string>>;

  constructor(data: Partial<DbStringType>) {
    if(!data.name) throw new Error('Name is required');
    if(!data.delimiter) throw new Error('Delimiter is required');
    if(data.terminator !== undefined && typeof data.terminator !== 'number') throw new Error('Terminator must be a number');
    if(!data.layers || !data.layers.length) throw new Error('Layers are required');

    this.name = data.name;
    this.delimiter = data.delimiter;
    this.terminator = data.terminator;
    this.commands = data.commands ?? {};
    this.layers = data.layers;
    this.greedyTerminator = data.greedyTerminator ?? false;
    this.dictionaries = data.dictionaries ?? {};
    this.commandLookup = Object.values(this.commands).reduce((acc, x) => {
      acc[x.id] = x;
      return acc;
    }, {} as Record<number, DbStringCommand>);
    this.dictionaryLookup = Object.values(this.dictionaries)
      .flatMap((y) => y.entries.map((z, ix) => ({ text: z, id: ((y.command ?? 0) << 8) | ((y.base ?? 0) + ix) })))
      .sort((a, b) => b.text.length - a.text.length);
    this.dictionaryOrder = data.dictionaryOrder ?? 'longest';
    if(this.dictionaryOrder !== 'longest' && this.dictionaryOrder !== 'leftToRight') throw new Error(`Unknown dictionaryOrder ${this.dictionaryOrder}`);
    this.modifiers = data.modifiers;
  }
}
