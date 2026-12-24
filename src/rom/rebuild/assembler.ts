import { RomProcessingConstants, Word, Byte, Long } from '../../types';
import { DbRoot } from '../../database';
import { AsmBlock } from '../../types/assembly';
import { ChunkFile } from '../../types';
import { StringProcessor } from './string-processor';
import { SortedMap } from './sorted-map';
import { AssemblerState } from './assembler-state';

// export class ConditionBlock extends AsmBlock {
//   public condition: string;
//   //public next: ConditionBlock | null = null;

//   constructor(location: number = 0, condition: string) {
//     super(location, 0, false, undefined, undefined, undefined);
//     this.condition = condition;
//   }
// }

/**
 * Main assembler class for parsing assembly files
 * Converted from GaiaLib/Rom/Rebuild/Assembler.cs
 */
export class Assembler {
  public readonly root: DbRoot;
  private readonly lines: string[];
  public currentLineIndex: number = 0;
  public readonly stringProcessor: StringProcessor;
  public file: ChunkFile;

  public lineBuffer: string = '';
  public includes = new Set<string>();
  public blocks: AsmBlock[] = [];
  public tags : Record<string, string> = {};
  public currentBlock?: AsmBlock;
  public lineCount: number = 0;
  //public blockIndex: number = 0;
  public lastDelimiter?: number;
  private partTypes?: Map<string, string>;
  private partNames?: Set<string>;

  /** The block of the blocks.json part being written: the last one opened by a part's label, else the file's first */
  public currentPart(): AsmBlock | undefined {
    if (!this.partNames) {
      this.partNames = new Set();
      for (const block of this.root.blocks) for (const part of block.parts) if (part.name) this.partNames.add(part.name);
    }
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const label = this.blocks[i].label;
      if (label && this.partNames.has(label)) return this.blocks[i];
    }
    return this.blocks[0];
  }

  /** The type of the part declared in blocks.json under this name, if any */
  public partType(name: string): string | undefined {
    if (!this.partTypes) {
      this.partTypes = new Map();
      for (const block of this.root.blocks) for (const part of block.parts) {
        if (part.name && part.type) this.partTypes.set(part.name, part.type);
      }
    }
    return this.partTypes.get(name);
  }
  public reqBank?: number;
  /** Files named by `?NOBANK` (patches only): they lose their `?BANK`. */
  public freedFiles = new Set<string>();
  public eof: boolean = false;
  public strDelimRegex: RegExp;
  public conditionFiles: string[];
  private conditionStack: Array<{ exit: boolean; parentFailing: boolean }> = [];
  private failCondition: boolean = false;

  constructor(dbRoot: DbRoot, file: ChunkFile, conditionFiles: string[]) {
    this.root = dbRoot;
    this.file = file;
    // Handle both Windows (\r\n) and Unix (\n) line endings
    this.lines = file.textData!.split(/\r?\n/);
    this.stringProcessor = new StringProcessor(this);
    this.strDelimRegex = new RegExp(`[${this.root.stringDelimiters.map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')}]`);
    this.conditionFiles = conditionFiles;
  }

  public parseAssembly(): { blocks: AsmBlock[], includes: Set<string>, reqBank?: number } {
    // Initialize root block (no label, location 0) and set as current
    this.currentBlock = new AsmBlock(this.file);
    this.blocks.push(this.currentBlock);
    
    // Initialize state machine and process text
    const state = new AssemblerState(this);
    try {
      state.processText();
    } catch (error: any | Error) {
      //console.error(error);
      error.message = `Error processing ${this.file.name} at line ${this.currentLineIndex - 1}: ${error.message}`;
      throw error;
    }

    return { 
      blocks: this.blocks, 
      includes: this.includes, 
      reqBank: this.reqBank 
    };
  }

  public getLine(): boolean {
    // This can happen
    if (this.eof) {
      return false;
    }

    // Keep processing what we already have
    if (this.lineBuffer.length > 0) {
      return true;
    }

    let rawLine: string | null = null;
    
    while (true) {
      // Read next line
      if (this.currentLineIndex >= this.lines.length) {
        if (this.lineBuffer.length === 0) {
          this.eof = true;
          return false;
        } else {
          rawLine = '';
        }
      } else {
        rawLine = this.lines[this.currentLineIndex++];
        this.lineBuffer += rawLine;
      }

      this.lineCount++;

      // Process hard line continuations (before comments)
      if (this.lineBuffer.endsWith('\\')) {
        this.lineBuffer = this.lineBuffer.slice(0, -1);
        continue;
      }

      // Ignore comments
      this.trimComments('--');
      this.trimComments(';');
      this.trimComments('//');

      // Trim
      this.lineBuffer = this.lineBuffer.replace(RomProcessingConstants.COMMA_SPACE_TRIM_REGEX, '');

      // This can happen
      if (this.lineBuffer.length === 0) {
        continue;
      }

      // Process directives
      if (this.lineBuffer[0] === '?') {
        this.processDirectives();
        this.lineBuffer = '';
        continue;
      }

      if(this.failCondition) {
        this.lineBuffer = '';
        continue;
      }

      // Process tags
      if (this.lineBuffer[0] === '!') {
        this.processTags();
        this.lineBuffer = '';
        continue;
      }

      //this.resolveTags();

      return true;
    }
  }

  private trimComments(sequence: string): void {
    // Look for the first instance of the comment sequence
    const index = this.lineBuffer.indexOf(sequence);
    if (index >= 0) {
      // Make sure it's not inside a string
      const strIndex = this.lineBuffer.search(this.strDelimRegex);
      
      // This works with line continuations because the string ending will not be on this line yet
      // If no string, string starts after comment, or last delimiter is before comment, trim it
      if (strIndex < 0 || 
          strIndex > index || 
          this.lineBuffer.lastIndexOf(this.lineBuffer[strIndex] || '') < index) {
        this.lineBuffer = this.lineBuffer.substring(0, index);
      }
    }
  }

  private processDirectives(): void {
          // Find end of directive
      let endIx = this.lineBuffer.search(RomProcessingConstants.COMMA_SPACE_REGEX);

    // Default to line length if no end characters
    if (endIx < 0) {
      endIx = this.lineBuffer.length;
    }

    let value = this.lineBuffer.substring(endIx).replace(/^[\s,\t]+/, '');

    switch (this.lineBuffer.substring(1, endIx).toUpperCase()) {
      // This is taken care of by the loader
      case 'BANK':
        this.reqBank = parseInt(value, 16);
        break;

      case 'NOBANK': {
        if (this.failCondition) break;
        const name = value.trim().replace(/'/g, '');
        if (!name) throw new Error(`${this.file.name}: ?NOBANK without a file name`);
        if (!this.file.type.isPatch) throw new Error(`${this.file.name}: ?NOBANK '${name}' is for patches; leave ?BANK out instead`);
        this.freedFiles.add(name);
        break;
      }

      case 'INCLUDE':
        if (value.length > 0) {
          this.includes.add(value.toUpperCase().replace(/'/g, ''));
        }
        break;

      case 'IF': {
        value = value.replace(/'/g, '');
        if(!value) throw new Error('IF without condition');
        const parentFailing = this.failCondition;
        if(parentFailing) {
          this.conditionStack.push({ exit: false, parentFailing: true });
        } else if(this.conditionFiles.includes(value)) {
          this.conditionStack.push({ exit: true, parentFailing: false });
          this.failCondition = false;
        } else {
          this.conditionStack.push({ exit: false, parentFailing: false });
          this.failCondition = true;
        }
        break;
      }

      case 'ELSEIF': {
        if(this.conditionStack.length === 0) throw new Error('ELSEIF without IF');
        value = value.replace(/'/g, '');
        if(!value) throw new Error('ELSEIF without condition');
        const frame = this.conditionStack[this.conditionStack.length - 1];
        if(frame.parentFailing || frame.exit) {
          this.failCondition = true;
        } else if(this.conditionFiles.includes(value)) {
          frame.exit = true;
          this.failCondition = false;
        } else {
          this.failCondition = true;
        }
        break;
      }

      case 'ELSE': {
        if(this.conditionStack.length === 0) throw new Error('ELSE without IF');
        if(value) throw new Error('ELSE with condition');
        const frame = this.conditionStack[this.conditionStack.length - 1];
        if(frame.parentFailing || frame.exit) {
          this.failCondition = true;
        } else {
          frame.exit = true;
          this.failCondition = false;
        }
        break;
      }

      case 'ENDIF': {
        if(this.conditionStack.length === 0) throw new Error('ENDIF without IF');
        if(value) throw new Error('ENDIF with condition');
        const popped = this.conditionStack.pop()!;
        this.failCondition = popped.parentFailing;
        break;
      }
    }
  }

  private processTags(): void {
    // Remove the '!' prefix and trim leading spaces
    this.lineBuffer = this.lineBuffer.substring(1).replace(/^[\s,\t]+/, '');

    // Process as many pairs as we can
    while (this.lineBuffer.length > 0) {
      // Default name and value
      let name = this.lineBuffer;
      let value: string | null = null;

      // Find first index of comma/space/tab
      let endIx = this.lineBuffer.search(/[\s,\t]/);

      if (endIx >= 0) {
        // Split into name and value
        name = this.lineBuffer.substring(0, endIx);
        value = this.lineBuffer.substring(endIx + 1).replace(/^[\s,\t]+/, '');

        // Find next index of comma/space/tab inside value
        const nextIx = value.search(/[\s,\t]/);
        if (nextIx >= 0) {
          // Line buffer then take the remainder
          this.lineBuffer = value.substring(nextIx + 1).replace(/^[\s,\t]+/, '');
          // Value takes up to next index
          value = value.substring(0, nextIx);
        } else {
          this.lineBuffer = ''; // No more pairs, clear buffer
        }
        
        // Assign name/value pair to tags
        this.tags[name] = value;

      } else {
        this.lineBuffer = ''; // Take all as name, clear buffer
      }
    }
  }

  // private resolveTags(): void {
  //   // Tags are sorted by length descending so longer tags are replaced first (avoids minor conflicts)
  //   for (const [key, value] of this.tags) {
  //     let ix: number;
  //     while ((ix = this.lineBuffer.toLowerCase().indexOf(key.toLowerCase())) >= 0) {
  //       this.lineBuffer = this.lineBuffer.substring(0, ix) + (value || '') + 
  //                         this.lineBuffer.substring(ix + key.length);
  //     }
  //   }
  // }

  public parseOperand(opnd: string): unknown {
    if (!opnd) return null;

    if(opnd.match(/^[a-fA-F0-9]{2,6}$/)){
      switch(opnd.length){
        case 2:
          return new Byte(parseInt(opnd, 16));
        case 4:
          return new Word(parseInt(opnd, 16));
        case 6:
          return new Long(parseInt(opnd, 16));
      }
    }

    return opnd;
  }

  public processRawData(): void {
    let reverse = false;

    // Immediate binary marker
    if (this.lineBuffer[0] === '#') {
      this.lineBuffer = this.lineBuffer.substring(1);
    }

    // Reverse binary marker
    if (this.lineBuffer[0] === '$') {
      reverse = true;
      this.lineBuffer = this.lineBuffer.substring(1);
    }

    let hex: string;
    const symbolIx = this.lineBuffer.search(RomProcessingConstants.SYMBOL_SPACE_REGEX);
    if (symbolIx >= 0) {
      hex = this.lineBuffer.substring(0, symbolIx);
      this.lineBuffer = this.lineBuffer.substring(symbolIx).replace(/^[, \t]+/, '');
    } else {
      hex = this.lineBuffer;
      this.lineBuffer = '';
    }

    if (hex.length > 0) {
      // Keep string values of address markers so they can be resolved later
      if (RomProcessingConstants.ADDRESS_SPACE.includes(hex[0])) {
        this.currentBlock!.objList.push(hex);
        this.currentBlock!.size += RomProcessingConstants.getSize(hex);
      } else {

        let mnemonicStr = this.tags[hex] ?? this.root.mnemonicsLookup[hex];
        if (mnemonicStr) hex = mnemonicStr;

        const data = this.hexStringToBytes(hex);
        if (data.length === 1) {
          this.currentBlock!.objList.push(new Byte(data[0]));
          this.currentBlock!.size++;
        } else {
          if (reverse) {
            data.reverse();
          }

          // Explicitly change two-byte data into number for easier processing later
          if (data.length === 2) {
            this.currentBlock!.objList.push(new Word(data[0] | (data[1] << 8)));
            this.currentBlock!.size += 2;
          } else {
            this.currentBlock!.objList.push(data);
            this.currentBlock!.size += data.length;
          }
        }
      }
    }
  }

  private hexStringToBytes(hex: string): Uint8Array {
    const result = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      result[i / 2] = parseInt(hex.substring(i, i + 2), 16);
    }
    return result;
  }
}
