import { Op } from '../../types/assembly';
import { AsmBlock, ChunkFile, ChunkFileUtils, DirectByte, FieldAddress, RomProcessingConstants, TypedNumber } from '../../types';
import { 
  AddressType, 
  MemberType,
  AddressSpace,
  TableEntry,
  StructDef,
  StringWrapper,
  LocationWrapper,
  Address,
  isListCut,
  isCountedValues,
  getListDelimiter,
  BlockReaderConstants
} from '../../types';
import { DbRoot } from '../../database';
import { BlockReader } from './blocks';
import { ReferenceManager } from './references';
import { PostProcessor } from './postprocessor';
import type { TransformWarning } from '../../types/transforms';
import { reportTransformWarnings } from './transform-warnings';

// Type tags for better object identification
export enum ObjectType {
  TableEntryArray = 'TableEntryArray',
  StructDef = 'StructDef',
  OpArray = 'OpArray',
  LocationWrapper = 'LocationWrapper',
  Address = 'Address',
  StringWrapper = 'StringWrapper',
  ByteArray = 'ByteArray',
  Array = 'Array',
  String = 'String',
  Number = 'Number',
  TypedNumber = 'TypedNumber'
}

export class BlockWriter {
  private _root: DbRoot;
  private _blockReader: BlockReader;
  private _referenceManager: ReferenceManager;
  private _postProcessor: PostProcessor;
  private _isInline: boolean = false;
  private _currentPart: AsmBlock | null = null;
  private _currentBlock: ChunkFile | undefined = undefined;
  /**
   * The delimiter the rebuild gives an empty untyped list `[ ]` written next in this file, mirroring the assembler:
   * the delimiter of the last struct written directly in an untyped list, cleared by a value written in a list.
   * null: not known (a file with transforms, or a list or struct inside code), so an empty list spells its delimiter.
   */
  private _lastDelimiter: number | undefined | null = undefined;
  private _structDepth = 0;
  private _opDepth = 0;
  private _entryName?: string;
  private _partTypes?: Map<string, string>;

  /** Transforms that were invalid or matched nothing while generating asm (see `getTransformWarnings`). */
  public readonly transformWarnings: TransformWarning[] = [];

  constructor(reader: BlockReader) {
    this._blockReader = reader;
    this._root = reader._root;
    this._referenceManager = reader._referenceManager;
    this._postProcessor = new PostProcessor(reader);
  }

  // async writeBlocks(outPath: string): Promise<void> {
  //   const res = DbRootUtils.getPath(this._root, BinType.Assembly);

  //   const folderPath = join(outPath, res.folder);

  //   for (const block of this._root.blocks) {
  //     const groupedFolderPath = block.group 
  //       ? join(folderPath, block.group)
  //       : folderPath;
      
  //     await fs.mkdir(groupedFolderPath, { recursive: true });

  //     const outFile = join(groupedFolderPath, `${block.name}.${res.extension}`);
      
  //     // Check if file exists, skip if it does
  //     try {
  //       await fs.access(outFile);
  //       continue;
  //     } catch {
  //       // File doesn't exist, continue with creation
  //     }

  //     const content = this.generateAsm(block);
      
  //     await fs.writeFile(outFile, content);
  //   }
  // }

  generateAllAsm(chunkFiles: ChunkFile[]): any[] {
    const lines: any[] = [];
    for (const block of chunkFiles) {
      lines.push({
        name: block.name,
        group: block.group,
        text: this.generateAsm(block)
      });
    }
    return lines;
  }

  generateAsm(block: ChunkFile): string{
    if(!block.parts) {
      throw new Error('Invalid block structure for generateAsm');
    }

    const lines: string[] = [];
    this._referenceManager = block.referenceManager!;
    this._currentBlock = block;
    // transforms rewrite the text after it is written, so what the assembler will see cannot be told here
    this._lastDelimiter = block.transforms?.length ? null : undefined;

    const notes = this._root.blockNotes[block.name];
    if (notes?.length > 0) {
      lines.push(...notes.split(/\r?\n/).map(line => `; ${line}`));
      lines.push('---------------------------------------------');
      lines.push('');
    }

    // Write bank information if not movable
    if (block.bank !== undefined) {
      lines.push(`?BANK ${block.bank.toString(16).toUpperCase().padStart(2, '0')}`);
      lines.push('');
    }

    // Write includes - these should be from the block's include list
    const includes = ChunkFileUtils.getIncludes(block);
    if (includes?.length > 0) {
      for (const inc of includes.sort((a, b) => a.name.localeCompare(b.name))) {
        lines.push(`?INCLUDE '${inc.name}'`);
      }
      lines.push('');
    }

    // Write mnemonics - these should be from the root mnemonics that are referenced in this block
    const mnemonics = this.getMnemonicsForBlock(block);
    if (mnemonics?.length > 0) {
      for (const [name, address] of mnemonics) {
        const paddedName = name.padEnd(30, ' ');
        lines.push(`!${paddedName} ${address}`); // ${address.toString(16).toUpperCase().padStart(4, '0')}`);
      }
      lines.push('');
    }

    // Apply any post processing defined for the block
    this._postProcessor.process(block);

    // Process each part
    for (const part of block.parts || []) {
      this._currentPart = part;
      this._isInline = true;

      lines.push('---------------------------------------------');

      try {
        const objectLines = this.writeObject(part.objList, -1);
        lines.push(...objectLines);
      } catch (error) {
        throw new Error(`Error writing object for part ${part.label}: ${error}`);
      }
    }

    let content = lines.join(RomProcessingConstants.NEWLINE);

    content = this.applyTransforms(block, content);

    if(!RomProcessingConstants.IS_WINDOWS){
      content = content.replace(/\r/g, '');
    }

    return content;
  };

  /** Applies the block's `transforms.json` regex replacements, recording a warning for each one that does nothing. */
  private applyTransforms(block: ChunkFile, content: string): string {
    block.transforms?.forEach((x, i) => {
      if (!x.key || x.value === undefined) return;

      const warn = (kind: TransformWarning['kind'], detail?: string) =>
        this.transformWarnings.push({ kind, block: block.name, index: i + 1, key: x.key, count: 1, detail });

      let regex: RegExp;
      try {
        regex = new RegExp(x.key, 'g');
      } catch (error) {
        warn('invalid-regex', error instanceof Error ? error.message : String(error));
        return;
      }

      if (!regex.test(content)) {
        warn('no-match');
        return;
      }

      regex.lastIndex = 0;
      content = content.replace(regex, x.value);
    });
    return content;
  }

  /**
   * All transforms that were not applied: blocks missing from blocks.json (found at load time)
   * plus patterns that were invalid or matched nothing in the blocks written so far.
   */
  getTransformWarnings(): TransformWarning[] {
    return [...this._root.transformWarnings, ...this.transformWarnings];
  }

  /** Prints a grouped summary of unapplied transforms to the console (silent when all were applied). */
  reportTransformWarnings(): TransformWarning[] {
    const warnings = this.getTransformWarnings();
    reportTransformWarnings(warnings);
    return warnings;
  }

  private getMnemonicsForBlock(block: ChunkFile): [string, string][] {
    if (!block.mnemonics) {
      return [];
    }

    return Object.entries(block.mnemonics)
      //.map(([k, v]) => [v, parseInt(k, 10)] as [string, number])
      .sort((a, b) => a[1].localeCompare(b[1]));
  }

  private resolveOperand(op: Op, obj: any, isBranch: boolean = false): any {

    if (obj instanceof DirectByte && obj.label) return obj.label;
    // a field operand is its own name or its number, never the RAM variable at that address
    if (obj instanceof FieldAddress) return obj.label ?? (obj.isShort ? obj.offset : obj.toString());

    if(obj instanceof TypedNumber) {
      const len = obj.size * 2;
      return obj.value.toString(16).toUpperCase().padStart(len, '0');
    }

    if (typeof obj === 'number') {
      if (op.mode === 'Immediate') {
        return obj;
      }
      return this._referenceManager.resolveName(obj, AddressType.Address, isBranch, this._currentBlock);
    }

    switch (this.getObjectType(obj)) {
      case ObjectType.LocationWrapper:
        const lw = obj as LocationWrapper;
        return this._referenceManager.resolveName(lw.location, lw.type, isBranch, this._currentBlock, lw.snes);
      case ObjectType.Address:
        const addr = obj as Address;
        const isWram = addr.isWram;
        let label = '';
  
        if (isWram || (addr.isCodeBank && addr.offset < Address.UPPER_BANK && (addr.isShort || (addr.bank & 0x7F) === 0))) {
          const offset = isWram ? addr.toInt() : addr.offset;
          label = this._root.mnemonics[offset];
          if (label) return (isWram && addr.isShort) ? `S_${label}` : (!isWram && !addr.isShort) ? `L_${label}` : label;
        }

        return addr.isShort ? addr.offset : addr.toString();

      // case ObjectType.StructDef:
      //   const struct = obj as StructDef;
      //   return struct;
    }
    

    // Preserve tag information on typed numbers without resolving names
    if (obj && obj instanceof TypedNumber) {
      // const typed = obj as { _tag: string; value: any };

      // // Byte/Word objects should remain untouched
      // if (typed._tag === 'Byte' || typed._tag === 'Word' || typed._tag === 'TypedNumber') {
      //   return obj;
      // }

      // if (typeof typed.value === 'number' && op.mode !== 'Immediate') {
      //   const resolved = this._blockReader.resolveName(typed.value, AddressType.Address, isBranch);
      //   return { ...typed, value: resolved };
      // }
      return obj;
    }
    return obj;
  }

  private getObjectType(obj: any): ObjectType {
    if (obj === null || obj === undefined) {
      return ObjectType.String;
    }

    // Check for explicit type tags first
    if (obj._tag) {
      return obj._tag as ObjectType;
    }

    if (obj instanceof TypedNumber) {
      return ObjectType.TypedNumber;
    }

    // Duck typing fallbacks
    if (Array.isArray(obj)) {
      if (obj.length > 0) {
        if (obj[0] && typeof obj[0] === 'object' && 'location' in obj[0] && 'object' in obj[0]) {
          return ObjectType.TableEntryArray;
        }
        if (obj[0] instanceof Op) {
          return ObjectType.OpArray;
        }
      }
      return ObjectType.Array;
    }

    if (obj instanceof Op) {
      return ObjectType.OpArray;
    }

    if (obj instanceof LocationWrapper) {
      return ObjectType.LocationWrapper;
    }

    if (obj instanceof Address) {
      return ObjectType.Address;
    }

    if (obj instanceof Uint8Array) {
      return ObjectType.ByteArray;
    }

    if (obj && typeof obj === 'object') {
      if ('string' in obj && 'type' in obj && 'marker' in obj && 'location' in obj) {
        return ObjectType.StringWrapper;
      }
      if ('name' in obj && 'parts' in obj) {
        return ObjectType.StructDef;
      }
    }

    if (typeof obj === 'string') {
      return ObjectType.String;
    }

    if (typeof obj === 'number') {
      return ObjectType.Number;
    }

    return ObjectType.String;
  }

  private writeObject(obj: any, depth: number, isBranch: boolean = false, isArray: boolean = false): string[] {
    const lines: string[] = [];

    const objType = this.getObjectType(obj);
    let objLines: string[];

    switch (objType) {
      case ObjectType.TableEntryArray:
        objLines = this.writeTableEntryArray(obj as TableEntry[], depth);
        break;

      case ObjectType.StructDef:
        objLines = this.writeStructDef(obj as StructDef, depth);
        break;

      case ObjectType.OpArray:
        objLines = this.writeOpArray(obj as Op[], depth);
        break;

      case ObjectType.LocationWrapper:
        const lw = obj as LocationWrapper;
        objLines = [this._referenceManager.resolveName(lw.location, lw.type, isBranch, this._currentBlock, lw.snes)];
        break;

      case ObjectType.Address:
        const addr = obj as Address;
        const isWram = addr.isWram;

        if (isWram || (addr.isCodeBank && addr.offset < Address.UPPER_BANK && (addr.isShort || (addr.bank & 0x7F) === 0))) {
          const offset = isWram ? addr.toInt() : addr.offset;
          const label = this._root.mnemonics[offset];
          if (label) {
            objLines = [(isWram && addr.isShort) ? `$S_${label}` : (!isWram && !addr.isShort) ? `$L_${label}` : `$${label}`];
            break;
          }
        }

        objLines = [`${isArray ? '#' : ''}$${addr.isShort ? addr.toOffsetString() : addr.toString()}`];
        break;

      case ObjectType.ByteArray:
        objLines = [
          `#${Array.from(obj as Uint8Array)
            .map(b => b.toString(16).toUpperCase().padStart(2, '0'))
            .join('')}`,
        ];
        break;

      case ObjectType.StringWrapper:
        objLines = this.writeStringWrapper(obj as StringWrapper);
        break;

      case ObjectType.Array:
        objLines = this.writeArray(obj as any[], depth);
        break;

      case ObjectType.Number:
        objLines = this.writeNumber(obj as number);
        break;

      case ObjectType.TypedNumber:
        objLines = this.writeTypedNumber(obj as any);
        break;

      case ObjectType.String:
        objLines = [String(obj)];
        break;

      default:
        objLines = [String(obj)];
        break;
    }

    lines.push(...objLines);

    return lines;
  }

  private writeTableEntryArray(tGroup: TableEntry[], depth: number): string[] {
    const lines: string[] = [];
    const isInline = this._isInline;
    //this._isInline = true;

    let first = true;
    for (const t of tGroup) {
      let name : string | undefined;

      if (t.location === this._currentPart?.location) name = this._currentPart.label;
      if (!name) name = this._referenceManager.tryGetName(t.location).referenceName;
      if (!name) name = this._referenceManager.createLocationFallbackName(t.location);
      
      this._entryName = name;
      const objectLines = this.writeObject(t.object, depth + 1);

      const notes = this._root.partNotes[name];
      if (notes?.length > 0) {
        lines.push('');
        if (!first) lines.push('---------------------------------------------');
        lines.push(...notes.split(/\r?\n/).map(line => `; ${line}`));
      }

      lines.push('');
      lines.push(`${name} ${objectLines[0]}`);
      if(objectLines.length > 1) lines.push(...objectLines.slice(1)); 
      first = false;
    }
    
    this._isInline = isInline;
    return lines;
  }

  private writeStructDef(structObj: StructDef, depth: number): string[] {
    const parts: string[] = [];
    const isInline = this._isInline;
    this._isInline = true;
    if (this._opDepth) this.forgetDelimiter();
    this._structDepth++;
    for (const part of structObj.parts) {
      const partLines = this.writeObject(part, depth);
      parts.push(partLines.join(RomProcessingConstants.NEWLINE));
    }
    this._structDepth--;
    const line = `${structObj.name} < ${parts.join(', ')} >`;
    this._isInline = isInline; // match C# spacing behaviour
    return [line];
  }

  private writeOpArray(opList: Op[], depth: number): string[] {
    this._opDepth++;
    try {
      return this.writeOpArrayLines(opList, depth);
    } finally {
      this._opDepth--;
    }
  }

  private writeOpArrayLines(opList: Op[], depth: number): string[] {
    const lines: string[] = [];
    lines.push('{');
    const isInline = this._isInline;
    this._isInline = true; // instructions follow immediately

    let first = true;
    for (const op of opList) {
      if (!first || depth > 0) {
        // Check for labels on subsequent instructions
        let label = this._referenceManager.tryGetName(op.location)?.referenceName;
        if (!label && first && depth > 0) label = this._referenceManager.createCodeLabel(op.location);
        if(label) {

          const notes = this._root.partNotes[label];
          if (notes?.length > 0) {
            lines.push('');
            lines.push(...notes.split(/\r?\n/).map(line => `; ${line}`));
          }

          lines.push('');
          lines.push(`  ${label}:`);
        }
      }

      first = false;

      let opLine = `    ${op.mnem} `;

      if (op.copDef) {
        // Handle COP instructions specially
        opLine += `[${op.copDef.name}]`;
        if (op.operands && op.operands.length > 1) {
          const operandStrings: string[] = [];
          for (let i = 1; i < op.operands.length; i++) {
            const operandLines = this.writeObject(op.operands[i], depth + 1, false);
            operandStrings.push(operandLines[0]);
          }
          opLine += ` ( ${operandStrings.join(', ')} )`;
        }
      } else if (op.operands && op.operands.length > 0) {
        const isBr = op.mnem[0] === 'J' || 
                    op.mode === 'PCRelative' ||
                    op.mode === 'PCRelativeLong';

        // Regular instruction formatting
        const resolvedOperand = this.resolveOperand(op, op.operands[0], isBr);
        const format = this._root.addrLookup[op.mode]?.formatString; // || this._root.config.asmFormats?.[op.code.mode];
        
        if (format) {
          let actualFormat = format;
          if (op.mode === 'Immediate' && op.size === 3) {
            actualFormat = format.replace('X2', 'X4');
          }
          const resolvedSecondOperand = op.operands.length > 1 ? this.resolveOperand(op, op.operands[1], isBr) : undefined;
          opLine += this.formatOperand(actualFormat, [resolvedOperand, resolvedSecondOperand]);
        } else {
          // Default formatting based on operand type
          opLine += this.formatDefaultOperand(resolvedOperand, op.size);
        }
      }

      const comment = this._root.comments[op.location];
      if (comment || this._root.config.emitLineTracking) {
        opLine = opLine.padEnd(25, ' ') + ` ;`;
        if (this._root.config.emitLineTracking) opLine += ` {${op.location}}`;
        if (comment) opLine += ` ${comment}`;
      }

      lines.push(opLine);
    }
    
    lines.push('}');
    this._isInline = isInline; // ensure following object is separated by blank line
    return lines;
  }

  private formatDefaultOperand(operand: any, size: number): string {
    if (typeof operand === 'string') {
      return operand; // Already formatted
    }

    if (operand && operand instanceof TypedNumber) {
      return this.formatTypedNumber(operand);
    }

    if (typeof operand === 'number') {
      const hexSize = (size - 1) * 2;
      const hex = operand.toString(16).toUpperCase().padStart(hexSize, '0');
      return `$${hex}`;
    }
    
    return String(operand);
  }

  private writeStringWrapper(stringObj: StringWrapper): string[] {
    let str = stringObj.string;
    
    // Process string references
    const stringReferenceChars = ['~', '^'];
    for (const char of stringReferenceChars) {
      let ix = str.indexOf(char);
      while (ix >= 0) {
        const hexStr = str.substring(ix + 1, ix + 7);
        const rawAddr = parseInt(hexStr, 16);
        const adrs = new Address((rawAddr >> 16) & 0xFF, rawAddr & 0xFFFF, this._blockReader._root.config.memoryMode);
        const addressType = char === '^' ? AddressType.Offset : AddressType.Address;
        let name = '';
        
        if (adrs.isROM) {
          // the bank byte as encoded (3-byte references), so another mirror than the rebuild's own choice is kept
          name = this._referenceManager.resolveName(adrs.toLocation(), addressType, false, this._currentBlock,
            addressType === AddressType.Address ? rawAddr : undefined);
        } else if(addressType === AddressType.Offset) {
          name = adrs.offset.toString(16).toUpperCase().padStart(4, '0');
        } else {
          name = adrs.toString();
        }
        
        str = str.replace(str.substring(ix, ix + 7), name);
        ix = str.indexOf(char);
      }
    }

    const refChar = stringObj.type.delimiter;
    let marker = stringObj.marker;
    
    if (marker <= 0) marker = this._referenceManager.markerTable.get(stringObj.location) ?? 0;

    if (marker > 0) {
      let six = 0;
      let mix = 0;
      
      while (mix < marker) {
        if (str[six] === '[' || str[six] === '{') {
          const eix = str.indexOf(str[six] === '[' ? ']' : '}', six);
          const parts = str.substring(six + 1, eix).split(/[,: ]/);
          const use = stringObj.type.resolveCommand(parts);
          if(use) {
            mix += use.command.operandSize((ix) => parseInt(use.operands[ix], 16)) ?? use.operands.length;
          } else {
            mix += parts.length - 1;
          }
          six = eix + 1;
          mix++;
        } else if(str[six] === '\\') {
          six += RomProcessingConstants.NEWLINE.length + 1;
        } else {
          six++;
          mix++;
        }
      }
      
      str = str.substring(0, six) + '[::]' + str.substring(six);
    }

    //Expand dictionaries
    let dix = -1;
    while((dix = str.indexOf('{')) >= 0) {
      const eix = str.indexOf('}', dix);
      const parts = str.substring(dix + 1, eix).split(/[,: ]/);
      const cmd = stringObj.type.commands[parts[0]];
      let entryText : string | undefined;

      if(cmd?.dictionary && parts.length > 1) {
        entryText = cmd.dictionary.entries[parseInt(parts[1], 16)];
      } else {
        const entryIx = parseInt(parts[0], 16);
        const dictionary = isNaN(entryIx) ? undefined 
          : Object.values(stringObj.type.dictionaries).find(d => 
            d.command === undefined && d.base !== undefined && entryIx >= d.base && entryIx < d.base + d.entries.length);
        if(dictionary) entryText = dictionary.entries[entryIx - dictionary.base!];
      }

      // an index past the dictionary's entries stays a command, so its bytes are kept
      str = str.substring(0, dix) + (entryText ?? `[${str.substring(dix + 1, eix)}]`) + str.substring(eix + 1);
    }

    //Remove marker bytes
    str = str.replace(/\[--\]/g, '');

    const sizeParam = stringObj.fixedSize ? `(${stringObj.fixedSize})` : '';

    return [`${refChar}${str}${refChar}${sizeParam}${stringObj.isRaw ? '!' : ''}`];
  }

  private writeArray(arr: any[], depth: number): string[] {
    if (isCountedValues(arr)) {
      if (this._opDepth) this.forgetDelimiter();
      return [arr.length ? `[ ${arr.map(x => this.writeObject(x, depth + 1, false, true).join(' ')).join(', ')} ]` : '[ ]'];
    }
    const lines: string[] = [];
    const indent = '  '.repeat(Math.max(0, depth));
    const isInline = this._isInline;
    lines.push('[');
    this._isInline = false; // start elements on their own lines
    const showIndex = arr.length > 1;

    if (this._opDepth) this.forgetDelimiter();
    // a list outside any struct has no type in the text: the structs written directly in it name the delimiter
    const untyped = this._structDepth === 0;
    const entryName = depth === 0 ? this._entryName : undefined;

    for (let i = 0; i < arr.length; i++) {
      const objLines = this.writeObject(arr[i], depth + 1, false, true);
      for (const line of objLines) lines.push(indent + '  ' + line);
      if (showIndex) lines[lines.length - 1] += `   ;${i.toString(16).toUpperCase().padStart(2, '0')}`;
      this.noteListElement(arr[i], objLines[0], untyped);
    }

    // An empty list that is an entry of its own (for example the shared empty tail of a delimited table) has no
    // record to name its struct type, so the rebuild cannot tell its delimiter: write the delimiter as a value and
    // close with `]!`, so the rebuild writes exactly that.
    const listDelimiter = arr.length === 0 && depth === 0 ? getListDelimiter(arr) : undefined;
    const delimiter = listDelimiter ? this.structDelimiter(listDelimiter.type) : undefined;
    // `[ ]` when the rebuild will give it the same delimiter: the struct type of the blocks.json part of that name,
    // else the delimiter of the last struct written in a list before it
    const inferred = delimiter === undefined || this._lastDelimiter === null ? null
      : (entryName !== undefined ? this.partDelimiter(entryName) : undefined) ?? this._lastDelimiter;
    if (delimiter !== undefined && inferred === delimiter) {
      lines.push(indent + ']');
    } else if (delimiter !== undefined) {
      // the value written in the list clears what the rebuild remembers
      if (this._lastDelimiter !== null) this._lastDelimiter = undefined;
      lines.push(indent + '  ' + (delimiter >= BlockReaderConstants.BYTE_DELIMITER_THRESHOLD
        ? `#${delimiter.toString(16).toUpperCase().padStart(4, '0')}`
        : `#${delimiter.toString(16).toUpperCase().padStart(2, '0')}`));
      lines.push(indent + ']!');
    } else {
      // `]!`: the list stopped before its delimiter, at its part end or where another entry starts (see isListCut)
      lines.push(indent + (isListCut(arr) ? ']!' : ']'));
    }
    this._isInline = isInline;
    return lines;
  }

  /** Mirrors the assembler on an element written in a list: a struct directly in an untyped list sets the
   *  remembered delimiter, a value (a line starting with an address-space character) clears it */
  private noteListElement(obj: unknown, firstLine: string | undefined, untyped: boolean): void {
    if (this._lastDelimiter === null) return;
    switch (this.getObjectType(obj)) {
      case ObjectType.Array:
      case ObjectType.StringWrapper:
        return; // a nested list noted its own elements; a string leaves it as it is
      case ObjectType.StructDef:
        if (untyped) this._lastDelimiter = this.structDelimiter((obj as StructDef).name, true);
        return;
      default:
        if (firstLine !== undefined && RomProcessingConstants.ADDRESS_SPACE.includes(firstLine[0])) this._lastDelimiter = undefined;
        else this.forgetDelimiter();
    }
  }

  private forgetDelimiter(): void {
    this._lastDelimiter = null;
  }

  /** The delimiter of a struct type, or of its parent (as the assembler takes it) */
  private structDelimiter(type: string, withParent: boolean = false): number | undefined {
    const norm = (t: string) => t.replaceAll('-', '_').replaceAll(' ', '_').toLowerCase();
    const struct = this._root.structs[norm(type)];
    if (!withParent || struct?.delimiter !== undefined) return struct?.delimiter;
    return struct?.parent ? this._root.structs[norm(struct.parent)]?.delimiter : undefined;
  }

  /** The delimiter of the struct type of the blocks.json part with this name, if any (the assembler's partType) */
  private partDelimiter(name: string): number | undefined {
    if (!this._partTypes) {
      this._partTypes = new Map();
      for (const block of this._root.blocks) for (const part of block.parts) {
        if (part.name && part.type) this._partTypes.set(part.name, part.type);
      }
    }
    const type = this._partTypes.get(name);
    return type ? this.structDelimiter(RomProcessingConstants.stripMarkers(type).name) : undefined;
  }

  private writeNumber(num: number): string[] {
    // Format numbers based on value and size
    if (num <= 0xff) {
      // Mirror C# BlockWriter: bytes omit the '$' prefix
      return [`#${num.toString(16).toUpperCase().padStart(2, '0')}`];
    }

    if (num <= 0xffff) {
      return [`#$${num.toString(16).toUpperCase().padStart(4, '0')}`];
    }

    return [`#$${num.toString(16).toUpperCase().padStart(6, '0')}`];
  }

  private formatTypedNumber(num: TypedNumber): string {
    if (typeof num.value === 'number') {
      const width = num.size * 2;
      const hex = num.value.toString(16).toUpperCase().padStart(width, '0');
      return num.size === 1 ? `#${hex}` : `#$${hex}`;
    }

    return `#${num.value}`;
  }

  private writeTypedNumber(num: TypedNumber): string[] {
    return [this.formatTypedNumber(num)];
  }

  private formatOperand(format: string, operands: any[]): string {
    return format.replace(/\{(\d+)(?::([^}]+))?\}/g, (match, index, formatSpec) => {
      const operand = operands[parseInt(index)];
      if (operand && typeof operand === 'object' && operand._tag && 'value' in operand) {
        const value = operand.value;
        if (formatSpec && typeof value === 'number' && formatSpec.startsWith('X')) {
          const width = parseInt(formatSpec.substring(1)) || 2;
          return value.toString(16).toUpperCase().padStart(width, '0');
        }
        return String(value);
      }

      if (formatSpec && typeof operand === 'number') {
        if (formatSpec.startsWith('X')) {
          const width = parseInt(formatSpec.substring(1)) || 2;
          return operand.toString(16).toUpperCase().padStart(width, '0');
        }
      }
      return String(operand);
    });
  }
} 