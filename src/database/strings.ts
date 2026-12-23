import { MemberType } from '../types/members';

/** An operand that repeats: `Type[@N]`, as many times as the value of operand N (decimal, counted from 0) says */
const COUNTED_OPERAND = /^(.+)\[@(\d+)\]$/;

/** The size in bytes of one operand, or undefined for one without a fixed size */
function operandTypeSize(type: string): number | undefined {
  switch (type) {
    case MemberType.Byte: return 1;
    case MemberType.Word: case MemberType.Offset: return 2;
    case MemberType.Address: case MemberType.Location: return 3;
    default: return undefined;
  }
}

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
  /** Names for values of the first operand, keyed by that value: `[Name]` is written instead of `[COMMAND:value]` */
  public subNames?: Record<string, string>;
  /** Whether an operand of this command (or of one of its sub-commands) is a counted one, `Type[@N]` */
  public readonly counted: boolean;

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
    this.subNames = data.subNames ?? undefined;

    if(this.subNames) {
      if(this.types[0] !== MemberType.Byte) throw new Error(`String command ${this.name}: subNames needs a Byte as the first operand`);
      for(const [value, name] of Object.entries(this.subNames)) {
        if(!/^\d+$/.test(value) || +value > 0xFF) throw new Error(`String command ${this.name}: subNames key ${value} is not a decimal byte`);
        if(!/^[A-Za-z_]\w*$/.test(name)) throw new Error(`String command ${this.name}: '${name}' cannot be a command name`);
      }
    }

    const lists = [this.types, ...Object.keys(this.subTypes ?? {}).map(x => this.typesFor(+x))];
    this.counted = lists.some(x => x.some(t => COUNTED_OPERAND.test(t)));
    if(this.counted) lists.forEach(x => this.checkCounted(x));
  }

  /** A counted operand needs an item with a fixed size, and its count in an earlier Byte that is not counted itself */
  private checkCounted(types: string[]): void {
    types.forEach((t, ix) => {
      const m = COUNTED_OPERAND.exec(t);
      if(!m) return;
      if(operandTypeSize(m[1]) === undefined) throw new Error(`String command ${this.name}: ${t} repeats a type without a fixed size`);
      if(+m[2] >= ix || types[+m[2]] !== MemberType.Byte) throw new Error(`String command ${this.name}: ${t} needs a Byte as operand ${m[2]}, before it`);
      if(types.slice(0, ix).includes(MemberType.Binary)) throw new Error(`String command ${this.name}: ${t} cannot follow a Binary`);
    });
  }

  /** The operand types of this command, with the sub-command's own operands when the first operand picks some */
  public typesFor(sub: number | undefined): string[] {
    const extra = sub !== undefined ? this.subTypes?.[sub.toString()] : undefined;
    return extra ? [...this.types, ...extra] : this.types;
  }

  /**
   * The operand types of one use of this command: sub-command operands added, and counted ones written out as often as
   * they occur. `valueAt` gives the value of a Byte operand by its place in the result and its distance in bytes from
   * the first operand.
   */
  public operandTypes(valueAt: (index: number, offset: number) => number | undefined): string[] {
    const types = this.types.length && this.subTypes ? this.typesFor(valueAt(0, 0)) : this.types;
    if(!this.counted) return types;

    const out: string[] = [];
    const values: (number | undefined)[] = [];
    let offset = 0;
    types.forEach((t, ix) => {
      const m = COUNTED_OPERAND.exec(t);
      const type = m ? m[1] : t;
      if(type === MemberType.Byte && !m) values[ix] = valueAt(out.length, offset);
      for(let n = m ? values[+m[2]] || 0 : 1; n > 0; n--) {
        out.push(type);
        offset += operandTypeSize(type) ?? 0;
      }
    });
    return out;
  }

  /** The size in bytes of the operands of one use, or undefined when one (Binary) runs to its own delimiter */
  public operandSize(valueAt: (index: number, offset: number) => number | undefined): number | undefined {
    let size = 0;
    for (const t of this.operandTypes(valueAt)) {
      const one = operandTypeSize(t);
      if(one === undefined) return undefined;
      size += one;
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
  /** Commands by the name of their first operand's value (`subNames`) */
  public subCommandLookup: Map<string, { command: DbStringCommand, value: number }>;
  public layers: DbStringLayer[];
  public greedyTerminator: boolean;
  public dictionaries: Record<string, DbStringDictionary>;
  public dictionaryLookup: { text: string, id: number }[];
  /**
   * How a rebuild picks the dictionary entries of a string. `longest` (default): the longest entry first, wherever it is
   * in the string, then the next. `leftToRight`: from the start of the string, the longest entry that fits at each place.
   */
  public dictionaryOrder: 'longest' | 'leftToRight';
  /**
   * When true, an entry is used only at the start of a word: at the start of the string, or after a character that is
   * not a letter (a space, punctuation, a digit or a command). Quintet's text packer works that way.
   */
  public dictionaryWordStart: boolean;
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
    this.subCommandLookup = new Map();
    for(const command of Object.values(this.commands)) {
      for(const [value, name] of Object.entries(command.subNames ?? {})) {
        if(Object.hasOwn(this.commands, name) || this.subCommandLookup.has(name)) throw new Error(`String type ${this.name}: command name '${name}' is used twice`);
        this.subCommandLookup.set(name, { command, value: +value });
      }
    }
    this.dictionaryLookup = Object.values(this.dictionaries)
      .flatMap((y) => y.entries.map((z, ix) => ({ text: z, id: ((y.command ?? 0) << 8) | ((y.base ?? 0) + ix) })))
      .sort((a, b) => b.text.length - a.text.length);
    this.dictionaryOrder = data.dictionaryOrder ?? 'longest';
    if(this.dictionaryOrder !== 'longest' && this.dictionaryOrder !== 'leftToRight') throw new Error(`Unknown dictionaryOrder ${this.dictionaryOrder}`);
    this.dictionaryWordStart = data.dictionaryWordStart ?? false;
    this.modifiers = data.modifiers;
  }

  /**
   * The command that the parts of a `[NAME:operand,...]` stand for, with its operands as written. The name of a
   * sub-command (`subNames`) stands for the command and its first operand.
   */
  public resolveCommand(parts: string[]): { command: DbStringCommand, operands: string[] } | undefined {
    const sub = this.subCommandLookup.get(parts[0]);
    if(sub) return { command: sub.command, operands: [sub.value.toString(16).toUpperCase(), ...parts.slice(1)] };
    const command = this.commands[parts[0]];
    return command ? { command, operands: parts.slice(1) } : undefined;
  }
}
