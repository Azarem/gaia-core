import { RomDataReader } from './reader';
import {
  Address,
  AddressType,
  AddressSpace,
  LocationWrapper,
  MemberType,
  Byte,
  Word,
} from '../../types';
import type { CopDef, CopPart } from '../../database';
import { copListCount, copListEnds, COP_LIST_MAX } from '../../database/cop';
import type { BlockReader } from './blocks';
import { TransformProcessor } from './transforms';
import { Registers } from '../../assembly';

/**
 * Handles COP (Coprocessor) command processing
 * Converted from GaiaLib/Rom/Extraction/CopCommandProcessor.cs
 */
export class CopCommandProcessor {
  private readonly _blockReader: BlockReader;
  private readonly _romDataReader: RomDataReader;
  private readonly _transformProcessor: TransformProcessor;

  constructor(blockReader: BlockReader, transformProcessor: TransformProcessor) {
    this._blockReader = blockReader;
    this._romDataReader = blockReader._romDataReader;
    this._transformProcessor = transformProcessor;
  }

  /**
   * Parses a COP command based on its definition
   */
  public parseCopCommand(copDef: CopDef, operands: unknown[], reg: Registers): void {

    let parts = copDef.parts;

    if(copDef.conditions) {
      for(const condition of copDef.conditions) {
        let value = this._romDataReader.romData[this._romDataReader.position + condition.offset];
        if(condition.value >= 256) {
          value |= this._romDataReader.romData[this._romDataReader.position + condition.offset + 1] << 8;
        }
        if(condition.logic === '&') {
          if(value & condition.value) {
            parts = condition.parts;
            break;
          }
        } else if(value === condition.value) {
          parts = condition.parts;
          break;
        }
      }
    }

    // Values of the plain parts by part index, for list counts
    const values: (number | undefined)[] = [];
    const complete = this.readParts(parts, operands, reg, values);

    // A list that cannot be read (data decoded as code) ends the command and the code, as halt does
    if(copDef.halt || !complete) {
      this._blockReader.noteType(this._romDataReader.position, "~Branch", true, reg);
    }
  }

  /**
   * Reads the operands of the parts; a list part reads as many items as its count or its end item says. Returns false
   * when a list cannot be read: a count below 0 or above COP_LIST_MAX, or no end item within COP_LIST_MAX items. The
   * operands read up to that list stay, the rest is not read.
   */
  private readParts(parts: CopPart[], operands: unknown[], reg: Registers, values: (number | undefined)[]): boolean {
    for (const [index, part] of parts.entries()) {
      if (typeof part === 'string') {
        values[index] = this.readPart(part, operands, reg);
        continue;
      }
      let n: number | undefined;
      if (part.count !== undefined) {
        try { n = copListCount(part, values); } catch { n = undefined; }
      } else {
        n = this.countUntil(part.repeat, (v) => copListEnds(part, v));
      }
      if (n === undefined) return false;
      for (let i = 0; i < n; i++) for (const p of part.repeat) this.readPart(p, operands, reg);
    }
    return true;
  }

  /** Items of an until list from the current position, looked up without reading; undefined without an end item. */
  private countUntil(repeat: string[], ends: (value: number) => boolean): number | undefined {
    const size = repeat.reduce((sum, p) => sum + this.partSize(p), 0);
    const rom = this._romDataReader.romData;
    let at = this._romDataReader.position;
    for (let i = 0; i < COP_LIST_MAX; i++, at += size) {
      if (at + size > rom.length) return undefined;
      const value = this.partSize(repeat[0]) === 1 ? rom[at] : rom[at] | (rom[at + 1] << 8);
      if (ends(value)) return i + 1;
    }
    return undefined;
  }

  /** Bytes of one operand type. */
  private partSize(partStr: string): number {
    const bankHintIx = partStr.indexOf('$');
    if (bankHintIx > 0) partStr = partStr.substring(0, bankHintIx);
    const addrType = Address.typeFromCode(partStr[0]);
    const memberType = this.tryParseMemberType(addrType !== AddressType.Unknown ? addrType.toString() : partStr);
    if (memberType === null) throw new Error('Cannot use structs in cop def');
    return this.getMemberTypeSize(memberType);
  }

  /** Reads one operand; returns its value when it is a plain Byte or Word. */
  private readPart(partStr: string, operands: unknown[], reg: Registers): number | undefined {
    {
      let bank : number | null = null;

      //Trim the end for bank hints
      const bankHintIx = partStr.indexOf('$')
      if(bankHintIx > 0) {
        if(partStr[bankHintIx + 1] === '$') bank = reg.value['dataBank'] ?? this._blockReader._root.config.defaultBank ?? 0x81;
        else bank = parseInt(partStr.substring(bankHintIx + 1).replace('*', ''), 16);
        partStr = partStr.substring(0, bankHintIx);
      }

      // Use the first character to determine the address type (for pointers)
      const addrType = Address.typeFromCode(partStr[0]);
      const isPtr = addrType !== AddressType.Unknown;
      
      // Reference type is the target of a pointer from partStr, or the struct type if not a pointer
      const referenceType = isPtr ? partStr.substring(1) : this._blockReader._currentAsmBlock!.structName ?? 'Binary';
      
      // Member type resolves to the underlying pointer type, or partStr
      const memberTypeName = isPtr ? addrType.toString() : partStr;

      // Resolve member type name to a MemberType enum
      const memberType = this.tryParseMemberType(memberTypeName);
      if (memberType === null) {
        throw new Error('Cannot use structs in cop def'); // Only basic types are allowed in COP definitions
      }
      
      const xform = this._transformProcessor.getTransform();
      const op = this.readMemberTypeValue(memberType, partStr, isPtr, referenceType, addrType, bank);
      operands.push(this._transformProcessor.applyTransform(xform, op));
      return !isPtr && (memberType === MemberType.Byte || memberType === MemberType.Word) ? (op as Byte | Word).value : undefined;

      // If there is a label, ignore reading and use the label instead
      // const label = this._blockReader._root.labels[this._romDataReader.position];
      // if (label) {
      //   this._romDataReader.position += this.getMemberTypeSize(memberType);
      //   operands.push(label);
      // } else {
      //   operands.push(this.readMemberTypeValue(memberType, partStr, isPtr, referenceType, addrType, bank));
      // }

    }
  }

  private tryParseMemberType(memberTypeName: string): MemberType | null {
    // Check if the string matches any MemberType enum value (case-insensitive)
    const upperName = memberTypeName.toUpperCase();
    for (const [key, value] of Object.entries(MemberType)) {
      if (key.toUpperCase() === upperName) {
        return value;
      }
    }
    return null;
  }

  private getMemberTypeSize(memberType: MemberType): number {
    switch (memberType) {
      case MemberType.Byte:
        return 1;
      case MemberType.Word:
      case MemberType.Offset:
        return 2;
      case MemberType.Address:
        return 3;
      default:
        throw new Error('Unsupported COP member type');
    }
  }

  private readMemberTypeValue(
    memberType: MemberType,
    partStr: string,
    isPtr: boolean,
    referenceType: string,
    addrType: AddressType,
    bank: number | null
  ): unknown {
    switch (memberType) {
      case MemberType.Byte:
        return new Byte(this._romDataReader.readByte());
      case MemberType.Word:
        return new Word(this._romDataReader.readUShort());
      case MemberType.Offset:
        return this.createCopLocation(this._romDataReader.readUShort(), bank, partStr, isPtr, referenceType, addrType);
      case MemberType.Address:
        return this.createCopLocation(this._romDataReader.readUShort(), this._romDataReader.readByte(), partStr, isPtr, referenceType, addrType);
      default:
        throw new Error('Unsupported COP member type');
    }
  }

  private createCopLocation(
    offset: number, 
    bank: number | null, 
    partStr: string, 
    isPtr: boolean, 
    otherStr: string, 
    type: AddressType
  ): unknown {
    if (bank === null && offset === 0) {
      return new Word(offset);
    }

    const resolvedBank = bank ?? Address.resolveBank(this._romDataReader.position, this._blockReader._root.config.memoryMode);

    const addr = new Address(resolvedBank, offset, this._blockReader._root.config.memoryMode, type === AddressType.Offset);
    if (addr.isROM) {
      const location = addr.toLocation();
      if (partStr !== 'Address' && isPtr && !this._blockReader._root.rewrites[location]) {
        this._blockReader.noteType(location, otherStr, true);
      }

      // When address is unknown, try to use the part string (for Offset or Address)
      if (type === AddressType.Unknown) {
        type = this.tryParseAddressType(partStr) ?? AddressType.Unknown;
      }

      return new LocationWrapper(location, type);
    }
    return addr;
  }

  private tryParseAddressType(addressTypeName: string): AddressType | null {
    // Check if the string matches any AddressType enum value (case-insensitive)
    const upperName = addressTypeName.toUpperCase();
    for (const [key, value] of Object.entries(AddressType)) {
      if (key.toUpperCase() === upperName) {
        return value;
      }
    }
    return null;
  }
} 