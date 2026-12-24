import { Byte, RomProcessingConstants, AsmBlock, Op, Word, Long, MemberType, ModuleReference } from '../../types';
import { DbRoot, DbStruct, OpCode } from '../../database';
import type { Assembler } from './assembler';
import { AsmReader } from '../extraction/asm';
import { TypeParser } from '../extraction';

/**
 * Assembler state machine for processing assembly text
 * Converted from GaiaLib/Rom/Rebuild/AssemblerState.cs
 */
export class AssemblerState {
  private readonly dbStruct?: DbStruct;
  private readonly parentStruct?: DbStruct;
  private readonly root: DbRoot;
  private readonly discriminator?: number;
  private readonly discriminatorLogic?: string;
  private readonly discriminatorSize: number | undefined;
  private delimiter?: number;
  private memberOffset: number;
  private dataOffset: number;
  private readonly memberTypes?: string[];
  private currentType?: string;
  private readonly context: Assembler;
  private readonly openTag?: string;
  /** An untyped array: the block and its size when the array opened, to tell an empty array at its close */
  private readonly openBlock?: AsmBlock;
  private readonly openSize: number = 0;
  /** A list of plain values counted by an earlier member (`Byte[@1]`): it has no delimiter */
  private readonly countedValues: boolean = false;

  constructor(context: Assembler, structType?: string, openTag?: string, saveDelimiter: boolean = false) {
    this.context = context;
    this.root = context.root;
    this.openTag = openTag;


    if (structType) {
      const counted = /\[@\d+\]$/.test(structType);
      // Strip array count and member length index from the struct type
			structType = structType.replace(/\[@?[A-Fa-f0-9]+\]$/, "");

      const cleanedType = structType.replaceAll('-', '_').replaceAll(' ', '_').toLowerCase();
      this.dbStruct = this.root.structs[cleanedType];
      if (!this.dbStruct) {
        if (openTag === '<' || !TypeParser.tryParseMemberType(structType)) {
          throw new Error(`Unknown struct type: ${structType}`);
        }
        this.countedValues = counted && openTag === '[';
      } else {
        const parentName = this.dbStruct.parent?.replaceAll('-', '_').replaceAll(' ', '_').toLowerCase();
        this.parentStruct = this.root.structs[parentName ?? ''];
        if (parentName && !this.parentStruct) throw new Error(`Unknown parent struct type: ${parentName}`);
      }
    } else if (openTag === '<') {
      throw new Error(`Struct type required for < tag.`);
    }

    this.discriminator = this.parentStruct?.discriminator;
    this.discriminatorLogic = this.dbStruct?.discriminatorLogic ?? this.parentStruct?.discriminatorLogic ?? "=";
    this.discriminatorSize = this.parentStruct?.discriminatorSize ?? 1;
    this.delimiter = this.dbStruct?.delimiter;
    this.memberOffset = 0;
    this.dataOffset = 0;
    this.memberTypes = this.dbStruct?.types;
    this.currentType = this.memberTypes?.[this.memberOffset];

    if (saveDelimiter) {
      this.context.lastDelimiter = this.dbStruct?.delimiter ?? this.parentStruct?.delimiter;
    }

    if (openTag === '[' && !this.dbStruct) {
      this.openBlock = this.context.currentBlock;
      this.openSize = this.context.currentBlock?.size ?? 0;
    }
  }

  /**
   * The delimiter of an empty untyped array whose label is a part declared in blocks.json with a delimited struct
   * type. Nothing in the array names its type, and the delimiter of the last struct written before it may belong to
   * another type, or be missing at the start of a block.
   */
  private emptyArrayDelimiter(): number | undefined {
    const block = this.context.currentBlock;
    if (!this.openBlock || block !== this.openBlock || block.size !== this.openSize || !block.label) return undefined;
    const type = this.context.partType(block.label);
    if (!type) return undefined;
    const name = RomProcessingConstants.stripMarkers(type).name.replaceAll('-', '_').replaceAll(' ', '_').toLowerCase();
    return this.root.structs[name]?.delimiter;
  }

  /** `!label`: a value the struct member's module member type computes from the label's location */
  private processModuleReference(): void {
    const typeName = this.currentType;
    const type = typeName !== undefined ? this.root.memberTypes[typeName] : undefined;
    if (!type) {
      throw new Error(`Line ${this.context.lineCount}: '${this.context.lineBuffer.split(/[\s,>]/)[0]}' needs a struct member of a module member type, not ${typeName ?? 'none'}`);
    }
    const text = this.context.lineBuffer.substring(1);
    const end = text.search(RomProcessingConstants.SYMBOL_SPACE_REGEX);
    const label = end >= 0 ? text.substring(0, end) : text;
    this.context.lineBuffer = end >= 0 ? text.substring(end).replace(/^[, \t]+/, '') : '';
    const block = this.context.currentBlock!;
    block.objList.push(new ModuleReference(label, typeName!, type, this.context.currentPart()));
    block.size += type.size;
  }

  /** A plain number in a struct member of a module member type that encodes its own numbers (a big-endian word) */
  private encodeModuleValue(): void {
    const type = this.currentType !== undefined ? this.root.memberTypes[this.currentType] : undefined;
    if (!type?.encode) return;
    const block = this.context.currentBlock!;
    const last = block.objList[block.objList.length - 1];
    let value: number | undefined;
    if (last instanceof Byte || last instanceof Word || last instanceof Long) value = last.value;
    else if (last instanceof Uint8Array) value = last.reduce((sum, b, i) => sum + b * 2 ** (8 * i), 0);
    if (value === undefined) return;
    const bytes = type.encode(value);
    if (bytes.length !== type.size) throw new Error(`Line ${this.context.lineCount}: member type ${this.currentType} encoded ${bytes.length} bytes, not ${type.size}`);
    block.size += bytes.length - (last instanceof Uint8Array ? last.length : last.size);
    block.objList[block.objList.length - 1] = Uint8Array.from(bytes);
  }

  private checkDisc(): void {
    if (this.discriminator === this.dataOffset && this.discriminatorLogic === "=") {
      const discriminator = this.dbStruct!.discriminator!;
      const size = this.dbStruct!.discriminatorSize ?? this.discriminatorSize ?? 1;
      if(discriminator > 255 || size > 1) {
        this.context.currentBlock!.objList.push(new Word(discriminator));
        this.context.currentBlock!.size += 2;
        this.dataOffset += 2;
      } else {
        this.context.currentBlock!.objList.push(new Byte(discriminator));
        this.context.currentBlock!.size += 1;
        this.dataOffset += 1;
      }
    }
  }

  private advancePart(): void {
    if (this.currentType != null && this.discriminator != null) {
      this.dataOffset += this.root.memberTypes[this.currentType]?.size ?? RomProcessingConstants.getSize(this.currentType);
    }

    if (this.memberTypes != null && this.memberOffset + 1 < this.memberTypes.length) {
      this.currentType = this.memberTypes[++this.memberOffset];
    }
  }

  // private processOrigin(): void {
  //   this.context.lineBuffer = this.context.lineBuffer.substring(3).replace(/^[\s,\t]+/, '');
  //   if (this.context.lineBuffer.startsWith('$')) {
  //     this.context.lineBuffer = this.context.lineBuffer.substring(1);
  //   }

  //   let hex: string;
  //   const endIx = this.context.lineBuffer.search(/[\s,\t]/);
  //   if (endIx >= 0) {
  //     hex = this.context.lineBuffer.substring(0, endIx);
  //     this.context.lineBuffer = this.context.lineBuffer.substring(endIx + 1).replace(/^[\s,\t]+/, '');
  //   } else {
  //     hex = this.context.lineBuffer;
  //     this.context.lineBuffer = '';
  //   }

  //   const location = parseInt(hex, 16);

  //   this.context.blocks.push(this.context.currentBlock = new AsmBlock(this.context.file, location));
  //   //this.context.blockIndex++;
  // }

  private static doMath(operand: string): string {
    const ix = operand.search(/[-+]/);
    if (ix >= 0) {
      const op = operand[ix];

      const vix = operand.lastIndexOf('$', ix) + 1;

      const valueStr = operand.substring(vix, ix);
      if (valueStr.match(/^[a-fA-F0-9]+$/)) {
        const value = parseInt(valueStr, 16);
        
        let endIx = operand.substring(ix + 1).search(RomProcessingConstants.SYMBOL_SPACE_REGEX);
        endIx = endIx < 0 ? operand.length : (endIx + ix + 1);

        const number = parseInt(operand.substring(ix + 1, endIx), 16);
        const result = value + ((op === '-') ? -number : number);

        const len = (ix - vix) <= 2 ? 2 : (ix - vix) <= 4 ? 4 : 6;

        operand = operand.substring(0, vix) + result.toString(16).toUpperCase().padStart(len, '0') + operand.substring(endIx);
      }
    }
    return operand;
  }

  private tryCreateLabel(mnemonic: string, operand?: string): boolean {
    // Check that the operand has content
    if (!operand || operand.length === 0) {
      return false;
    }

    const labelChar = operand[0];

    // If our operand starts with a label space character, create a label
    if (!RomProcessingConstants.LABEL_SPACE.includes(labelChar)) {
      return false;
    }

    // Create new block for this label
    const newBlock = new AsmBlock(
      this.context.file,
      this.context.currentBlock!.location + this.context.currentBlock!.size,
      0,
      mnemonic,
      //undefined,
      //this.root.stringDelimiters.includes(operand[0])
    );
    // const conditionBlock = this.context.conditionBlock;
    // if(conditionBlock) {
    //   conditionBlock.objList.push(newBlock);
    // } else {
    this.context.blocks.push(newBlock);
    //}

    // Set as current
    this.context.currentBlock = newBlock;

    // Increment current block index
    //this.context.blockIndex++;

    // Remove label marker
    if (labelChar === ':') this.context.lineBuffer = this.context.lineBuffer.substring(1).replace(/^[\s,\t]+/, '');
    // } else if (labelChar === '[' || labelChar === '{') {
    //   this.context.lineBuffer = operand.substring(1).replace(/^[\s,\t]+/, '');

    //   // Process the next 
    //   const state = new AssemblerState(this.context, this.currentType);
    //   state.processText(labelChar);

    //   // Advance to next part
    //   this.advancePart();
    // }

    return true;
  }

  public processText(): void {
    this.checkDisc();

    while (!this.context.eof) {
      if (!this.context.getLine()) {
        return;
      }

      // if (this.context.lineBuffer.startsWith('DB')) {
      //   const hex = this.context.lineBuffer.substring(2).replace(HEX_REGEX, '');
      //   const data = this.hexStringToBytes(hex);
      //   this.context.currentBlock!.objList.push(data);
      //   this.context.currentBlock!.size += data.length;
      //   this.context.lineBuffer = '';
      //   continue;
      // }

      let mnemonic: string | null = null;
      let operand: string | null = null;
      let operand2: string | null = null;

      while (this.context.lineBuffer.length > 0) {
        const lineSymbol = this.context.lineBuffer[0];

        // Process strings
        if (this.root.stringDelimiters.includes(lineSymbol)) {
          this.context.stringProcessor.consumeString(lineSymbol);
          this.advancePart();
          continue;
        }

        // Process raw data
        if (RomProcessingConstants.ADDRESS_SPACE.includes(lineSymbol)) {
          if (lineSymbol === '!') this.processModuleReference();
          else {
            this.context.processRawData();
            this.encodeModuleValue();
          }

          if (this.openTag === '[') {
            this.context.lastDelimiter = undefined;
          }

          this.advancePart();
          continue;
        }

        if (lineSymbol === '>') {
          if (this.openTag === '<') {
            this.context.lineBuffer = this.context.lineBuffer.substring(1).replace(/^[\s,\t]+/, '');
            this.checkDisc();
            if(this.dbStruct?.tail !== undefined) {
              this.context.currentBlock!.objList.push(new Uint8Array(this.dbStruct.tail));
              this.context.currentBlock!.size += this.dbStruct.tail;
            }
          }
          return;
        }

        // Array Close
        if (lineSymbol === ']') {
          // `]!` closes a list that stopped before its delimiter, where another entry starts: no delimiter
          const noDelimiter = this.context.lineBuffer[1] === '!';
          this.context.lineBuffer = this.context.lineBuffer.substring(noDelimiter ? 2 : 1).replace(/^[\s,\t]+/, '');
          if (this.openBlock && this.openBlock === this.context.currentBlock) this.openBlock.openList = noDelimiter;
          if (noDelimiter) return;

          // A typed array (a struct member) closes with its own struct's delimiter only; an untyped one takes it from
          // the structs written in it
          if (!this.dbStruct && !this.countedValues) this.delimiter = this.emptyArrayDelimiter() ?? this.context.lastDelimiter;

          // Apply delimiter if set
          if (this.delimiter != null) {
            if (this.delimiter >= 0x100) {
              // When over the word boundary use two bytes
              this.context.currentBlock!.objList.push(new Word(this.delimiter, true));
              this.context.currentBlock!.size += 2;
            } else {
              // Otherwise default to single byte
              this.context.currentBlock!.objList.push(new Byte(this.delimiter, true));
              this.context.currentBlock!.size += 1;
            }
          }

          return;
        }

        if(lineSymbol === '{') {
          this.context.lineBuffer = this.context.lineBuffer.substring(1).replace(/^[\s,\t]+/, '');
          const state = new AssemblerState(this.context, this.currentType, '{');
          state.processText();
          this.advancePart();
          continue;
        }

        // Block close
        if (lineSymbol === '}') {
          if (this.openTag === '{') {
            this.context.lineBuffer = this.context.lineBuffer.substring(1).replace(/^[\s,\t]+/, '');
          }
          return;
        }

        // Array Open
        if (lineSymbol === '[') {
          this.context.lineBuffer = this.context.lineBuffer.substring(1).replace(/^[\s,\t]+/, '');
          const state = new AssemblerState(this.context, this.currentType, '[');
          state.processText();
          this.advancePart();
          continue;
        }

        // // Process origin tags
        // if (this.context.lineBuffer.startsWith('ORG')) {
        //   this.processOrigin();
        //   continue;
        // }

        // Byte-replacement labels with an argument (`Label.at(1F)`). The parentheses are symbol
        // characters, so the label has to be split off here, before the generic mnemonic/operand
        // separation. Only top-level patch labels are eligible.
        if (this.openTag === undefined && this.context.file.type.isPatch) {
          const atLabel = RomProcessingConstants.AT_LABEL_REGEX.exec(this.context.lineBuffer);
          if (atLabel) {
            mnemonic = atLabel[0];
            this.context.lineBuffer = this.context.lineBuffer.substring(atLabel[0].length).replace(/^[, \t]+/, '');
            operand = this.context.lineBuffer;
            break;
          }
        }

        // Separate instructions into mnemonic and operand parts
        const symbolIndex = this.context.lineBuffer.search(RomProcessingConstants.SYMBOL_SPACE_REGEX);
        if (symbolIndex > 0) {
          mnemonic = this.context.lineBuffer.substring(0, symbolIndex);
          operand = this.context.lineBuffer.substring(symbolIndex).replace(/^[, \t]+/, '');

          // Process object tags
          if (operand && operand.startsWith('<')) {
            this.context.lineBuffer = operand.substring(1).replace(/^[, \t]+/, '');
            // Only a struct written straight into an untyped array sets the delimiter that closes that array: a typed array
            // nested in it (asset_list's [asset<>]) closes with its own struct's delimiter and must not overwrite it
            const state = new AssemblerState(this.context, mnemonic, '<', this.openTag === '[' && !this.dbStruct && this.currentType == null);
            state.processText();
            mnemonic = null;
            continue;
          }
          
          this.context.lineBuffer = operand;
        } else {
          mnemonic = this.context.lineBuffer;
          this.context.lineBuffer = '';
        }

        break;
      }

      if (mnemonic && mnemonic.length > 0) {

        if(mnemonic == 'null' && this.dbStruct?.null !== undefined) {
          if(this.dbStruct.null > 255) {
            this.context.currentBlock!.objList.push(new Word(this.dbStruct.null));
            this.context.currentBlock!.size += 2;
          } else {
            this.context.currentBlock!.objList.push(new Byte(this.dbStruct.null));
            this.context.currentBlock!.size += 1;
          }
          continue;
        }

        // Get list of opcodes from mnemonic
        const codes = this.root.opLookup[mnemonic.toUpperCase()];

        // If no codes were found, try to create a label
        if (!codes || codes.length === 0) {
          if (this.tryCreateLabel(mnemonic, operand || undefined)) {
            continue;
          }

          // If label creation fails, throw exception
          throw new Error(`Unknown instruction line ${this.context.lineCount}: '${mnemonic}'`);
        }

        // Reset current assembler line
        this.context.lineBuffer = '';

        // A block may close on the line of its last instruction (`Label#3 { LDA #$CFFC }`). An operand never holds a
        // brace, so the instruction ends there and the brace is read next
        const close = operand?.indexOf('}') ?? -1;
        if (close >= 0) {
          this.context.lineBuffer = operand!.substring(close);
          operand = operand!.substring(0, close).trimEnd();
        }

        // No operand instructions
        if (!operand) {
          const opCode = codes.find(x => this.root.addrLookup[x.mode].size === 1);
          if (!opCode) throw new Error(`Unknown instruction line ${this.context.lineCount}: '${mnemonic}'`);
          this.context.currentBlock!.objList.push(new Op (opCode, 0, [], 1));
          this.context.currentBlock!.size++;
          continue;
        }
        
        const operandParts = operand.split(/[\s\t,()[\]#$&+-]/).filter(p => p.length > 0);

        for(let i = 0; i < operandParts.length; i++) {
          const part = operandParts[i];
          let mnemonicStr = this.context.tags[part] ?? this.root.mnemonicsLookup[part];
          if (mnemonicStr) operand = operand.replace(part, mnemonicStr);
        }

        // COP processing
        let opCode: OpCode | null = codes[0];
        if (opCode?.mnem === 'COP') {
          const parts = operand.split(/[\s\t,()[\]$#]/).filter(p => p.length > 0);
          const cmd = parts[0];

          let cop = this.root.copLookup[cmd];
          if (!cop && cmd.match(/^[a-fA-F0-9]{2}$/)) cop = this.root.copDef[parseInt(cmd, 16)];

          if(!cop) throw new Error(`Unknown COP command ${cmd}`);

          let size = 2;
          const operands : any[] = [ new Byte(cop.id) ];
          for(let i = 1; i < parts.length; i++) {
            let part = parts[i];

            if(part[0] === '#') part = part.substring(1);
            if(part[0] === '$') part = part.substring(1);
            
            if(part.match(/^[a-fA-F0-9]+$/)) {
              let value = parseInt(part, 16);
              if(part.length <= 2) {
                operands.push(new Byte(value));
                size++;
              } else if(part.length <= 4) {
                operands.push(new Word(value));
                size+=2;
              } else {
                operands.push(new Long(value));
                size+=3;
              }
            } else {
              operands.push(parts[i]);
              switch(part[0]) {
                case '^': size++; break;
                case '*':
                case '&': size += 2; break;
                case '%':
                case '!':
                case '@': size += 3; break;
                default: throw new Error(`Unknown COP operand ${part}`);
              }
            }
          }

          const copOp = new Op(opCode, 0, operands, size);
          copOp.copDef = cop;
          this.context.currentBlock!.objList.push(copOp);
          this.context.currentBlock!.size += size;
          continue;
        }

        operand = AssemblerState.doMath(operand);

        opCode = null;
        for (const code of codes) {
          // Keep branch operands until all blocks are processed (for labels)
          if (code.mode === 'PCRelative' || code.mode === 'PCRelativeLong') {
            opCode = code;
            break;
          }

          // Regex parse operand based on addressing mode
          const addrMode = this.root.addrLookup[code.mode]; 
          const regex = addrMode.parseRegex;
          if (regex) {
            const match = new RegExp(regex).exec(operand);
            if (match) {
              // Keep the current code
              opCode = code;

              // Operand is the "first" matched group
              operand = match[1];

              // Support for second operand (MVN/MVP)
              if (match.length > 2) {
                operand2 = match[2];
              }

              break;
            }
          }
        }

        if (operand!.startsWith('#')) {
          operand = operand!.substring(1);
        }

        if (operand!.startsWith('$')) {
          operand = operand!.substring(1);
        }

        if (opCode == null) {
          const addrIx = operand!.search(RomProcessingConstants.ADDRESS_SPACE_REGEX);
          if (addrIx && addrIx >= 0) {
            const eix = operand!.search(/[\s\t,\])]/);
            if (eix && eix >= 0) {
              operand = operand!.substring(addrIx, eix);
            }
          }

          opCode = codes.find(x => x.mode === 'Immediate')
            ?? codes.find(x => x.mode === 'AbsoluteLong')
            ?? codes.find(x => x.mode === 'Absolute')
            ?? null;

          if (opCode == null) {
            throw new Error(`Unable to determine mode/code line ${this.context.lineCount}: '${this.context.lineBuffer}'`);
          }
        }

        const opnd1 = this.context.parseOperand(operand!);

        const addrMode = this.root.addrLookup[opCode.mode];
        let size = addrMode.size;
        if (size === AsmReader.VARIABLE_SIZE_INDICATOR || opCode.mode === 'Immediate') {
          size = operand?.startsWith('^') || operand?.startsWith('<') || operand?.startsWith('>') || operand?.length === 2 ? 2 : 3;
        }

        const operands: unknown[] = operand2 != null ? [opnd1, this.context.parseOperand(operand2)] : [opnd1];

        this.context.currentBlock!.objList.push(new Op(opCode, 0, operands, size));

        this.context.currentBlock!.size += size;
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
