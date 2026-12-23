import { Registers } from '../../assembly';
import {
  AddressType,
  AddressSpace,
  Address,
  LocationWrapper,
  StatusFlags,
  Byte,
  Word,
  DirectByte,
  FieldAddress,
} from '../../types';
import { AsmBlockUtils } from '../../types/assembly';
import { RomDataReader } from './reader';
import { StackOperations } from './stack';
import { TransformProcessor } from './transforms';
import { CopCommandProcessor } from './cop';
import type { DbRoot, CopDef, OpCode } from '../../database';
import type { BlockReader } from './blocks';

/**
 * Context information for an operation being processed
 * Converted from GaiaLib/Rom/Extraction/AsmReader.cs OperationContext
 */
export class OperationContext {
  public size: number = 0;
  public nextAddress: number = 0;
  public xForm1: string | undefined = undefined;
  public xForm2: string | undefined = undefined;
  public copDef: CopDef | null = null;
}

/**
 * Handles different addressing modes for assembly instructions
 * Converted from GaiaLib/Rom/Extraction/AddressingModeHandler.cs
 */
export class AddressingModeHandler {
  private readonly _blockReader: BlockReader;
  private readonly _transformProcessor: TransformProcessor;
  private readonly _copProcessor: CopCommandProcessor;
  private readonly _dataReader: RomDataReader;

  constructor(blockReader: BlockReader, transformProcessor: TransformProcessor) {
    this._blockReader = blockReader;
    this._transformProcessor = transformProcessor;
    this._copProcessor = new CopCommandProcessor(blockReader, transformProcessor);
    this._dataReader = blockReader._romDataReader;
  }

  public processAddressingMode(code: OpCode, context: OperationContext, reg: Registers): unknown[] {
    const operands: unknown[] = [];

    switch (code.mode) {
      case 'Stack':
      case 'Implied':
      case 'Accumulator':
        this.handleStackOrImpliedMode(code.mnem, reg);
        break;

      case 'Immediate':
        this.handleImmediateMode(code.mnem, context.size, operands, reg);
        break;

      case 'AbsoluteIndexedIndirect':
        this.handleAbsoluteMode(code.mnem, undefined, context.nextAddress, reg.value['dataBank'], operands, reg, true);
        break;

      case 'AbsoluteIndirect':
      case 'AbsoluteIndirectLong':
      case 'Absolute':
      case 'AbsoluteIndexedX':
      case 'AbsoluteIndexedY':
        this.handleAbsoluteMode(code.mnem, undefined, context.nextAddress, reg.value['dataBank'], operands, reg);
        if (code.mode !== 'Absolute') this.markField(operands, code.mode === 'AbsoluteIndexedY');
        break;

      case 'AbsoluteLong':
      case 'AbsoluteLongIndexedX':
        this.handleAbsoluteLongMode(code.mnem, operands, reg);
        if (code.mode !== 'AbsoluteLong') this.markField(operands, false);
        break;

      case 'BlockMove':
        this.handleBlockMoveMode(operands, context);
        break;

      case 'DirectPage':
      case 'DirectPageIndexedIndirectX':
      case 'DirectPageIndexedX':
      case 'DirectPageIndexedY':
      case 'DirectPageIndirect':
      case 'DirectPageIndirectIndexedY':
      case 'DirectPageIndirectLong':
      case 'DirectPageIndirectLongIndexedY':
        this.handleDirectPageMode(code.mode, operands);
        break;

      case 'PCRelative':
        this.handlePCRelativeMode(code.mnem, operands, context.nextAddress, reg, false);
        break;

      case 'PCRelativeLong':
        this.handlePCRelativeMode(code.mnem, operands, context.nextAddress, reg, true);
        break;

      case 'StackRelative':
      case 'StackRelativeIndirectIndexedY':
        this.handleStackRelativeMode(operands);
        break;

      case 'StackInterrupt':
        this.handleStackInterruptMode(code.mnem, operands, context, reg);
        break;

      default:
        throw new Error(`Unknown addressing mode: ${code}`);
    }

    return operands;
  }

  private handleImmediateMode(mnemonic: string, size: number, operands: unknown[], reg: Registers): void {
    const operand = this.readImmediateOperand(size);
    operands.push(operand);
    this.updateRegisterForImmediateInstruction(mnemonic, operand, reg);
  }

  private readImmediateOperand(size: number) {
    return size === 3
      ? new Word(this._dataReader.readUShort())
      : new Byte(this._dataReader.readByte());
  }

  private updateRegisterForImmediateInstruction(
    mnemonic: string,
    operand: number | { value: number },
    reg: Registers
  ): void {
    const value = typeof operand === 'number' ? operand : operand.value;
    switch (mnemonic) {
      case 'LDA':
        reg.value['accumulator'] = this.calculateRegisterValue(reg.value['accumulator'], (reg.value['statusFlags'] & StatusFlags.AccumulatorMode) === StatusFlags.AccumulatorMode, value);
        break;

      case 'LDX':
        reg.value['xIndex'] = this.calculateRegisterValue(reg.value['xIndex'], (reg.value['statusFlags'] & StatusFlags.IndexMode) === StatusFlags.IndexMode, value);
        break;

      case 'LDY':
        reg.value['yIndex'] = this.calculateRegisterValue(reg.value['yIndex'], (reg.value['statusFlags'] & StatusFlags.IndexMode) === StatusFlags.IndexMode, value);
        break;

      case 'SEP':
      case 'REP':
        let statusFlags = reg.value['statusFlags'] ?? 0;
        if (mnemonic === 'SEP') {
          statusFlags |= value;
        } else {
          statusFlags &= ~value;
        }
        reg.value['statusFlags'] = statusFlags;
        break;
    }
  }

  private calculateRegisterValue(currentValue: number | undefined, flag: boolean, operand: number): number {
    if (flag) {
      // 16-bit mode: use full operand value
      return operand;
    } else {
      // 8-bit mode: preserve high byte
      return ((currentValue ?? 0) & 0xFF00) | (operand & 0xFF);
    }
  }

  private handleAbsoluteLongMode(mnemonic: string, operands: unknown[], reg: Registers): void {
    const refLoc = this._dataReader.readUShort();
    const bank = this._dataReader.readByte();
    const address = new Address(bank, refLoc, reg.mode);

    if (address.isROM) {
      const wrapper = new LocationWrapper(address.toLocation(), AddressType.Address, address.toInt());
      if (this.isJumpInstruction(mnemonic) && !(mnemonic === 'JML' && this.markInsideJump(wrapper.location, reg, true))) {
        this._blockReader.noteType(wrapper.location, 'Code', false, reg);
      }
      if(mnemonic === 'JML') this._blockReader._referenceManager.tryAddStruct(this._dataReader.position, '~Code');
      operands.push(wrapper);
    } else {
      operands.push(address);
    }
  }

  private handleBlockMoveMode(operands: unknown[], context: OperationContext): void {
    operands.push(new Byte(this._dataReader.readByte()));
    context.xForm2 = this._transformProcessor.getTransform();
    operands.push(new Byte(this._dataReader.readByte()));
  }

  /**
   * An indexed operand below `$100` (`$0024, Y`, `$7E0060, X`) reads a field of the slot in the index register. In a
   * part with direct page names it becomes a FieldAddress, named after the mnemonic at: the constant in the register + the
   * operand, when the register holds one (`LDX #$0300`); otherwise index + the register's offset in the slot (`INY`
   * moves it) + the operand, when the part has an `index`. Else (or after a loop moved the register) it is kept as a
   * number, never named after the direct page variable at that address.
   */
  private markField(operands: unknown[], byY: boolean): void {
    const part = this._blockReader._currentAsmBlock;
    const addr = operands[operands.length - 1];
    if (part?.direct === undefined || !(addr instanceof Address) || addr instanceof FieldAddress) return;
    if (addr.offset >= 0x100) return;
    if (!addr.isShort && (addr.bank & 0x7F) !== 0 && addr.bank !== 0x7E) return;
    const field = this.slotAddress(part, byY, addr.offset);
    operands[operands.length - 1] = new FieldAddress(addr.bank, addr.offset, addr.mode, addr.isShort, field);
  }

  /** The address an indexed operand reads (`offset` + X or Y), when the register's constant or slot is known; see markField. */
  private slotAddress(part: { index?: number; indexY?: number }, byY: boolean, offset: number): number | undefined {
    const base = this._blockReader.indexBase(byY);
    if (base?.exact !== undefined) return (base.exact + offset) & 0xFFFF;
    const index = byY ? part.indexY ?? part.index : part.index;
    if (index === undefined || base?.slot === undefined) return undefined;
    return (index + base.slot + offset) & 0xFFFF;
  }

  private handleDirectPageMode(mode: string, operands: unknown[]): void {
    const value = this._dataReader.readByte();
    const direct = this._blockReader._direct;
    const part = this._blockReader._currentAsmBlock;
    if (direct !== undefined && part?.direct !== undefined) {
      // X or Y usually holds the base of a slot: indexed operands are named only with a base for the part
      const indexed = mode === 'DirectPageIndexedX' || mode === 'DirectPageIndexedY' || mode === 'DirectPageIndexedIndirectX';
      if (!indexed) {
        operands.push(new DirectByte(value, (direct + value) & 0xFFFF));
        return;
      }
      const at = this.slotAddress(part, mode === 'DirectPageIndexedY', (direct + value) & 0xFFFF);
      if (at !== undefined) {
        operands.push(new DirectByte(value, at));
        return;
      }
    }
    operands.push(new Byte(value));
  }

  private handlePCRelativeMode(mnemonic: string, operands: unknown[], nextAddress: number, reg: Registers, isLong: boolean): void {
    const relative = isLong
      ? nextAddress + this._dataReader.readShort()
      : nextAddress + this._dataReader.readSByte();

    //this._blockReader.noteType(relative, 'Code', false, reg);
    if (!this.markInsideJump(relative, reg)) {
      this._blockReader._referenceManager.tryAddStruct(relative, "~Branch");
      this._blockReader.updateRegisterState(relative, reg);
    }

    //Add branch suggestion to immediately following instruction
    if(mnemonic === 'BRA' || mnemonic === 'BRL') this._blockReader.noteType(nextAddress, "~Branch", true, reg);

    operands.push(new LocationWrapper(relative, isLong ? AddressType.WRelative : AddressType.Relative));
  }

  private handleStackRelativeMode(operands: unknown[]): void {
    operands.push(new Byte(this._dataReader.readByte()));
  }

  private handleStackInterruptMode(mnemonic: string, operands: unknown[], context: OperationContext, reg: Registers): void {
    const cmd = this._dataReader.readByte();
    operands.push(new Byte(cmd));

    if (mnemonic === 'COP') {
      const copDef = this._blockReader._root.copDef[cmd];
      if (!copDef) {
        //throw new Error('Unknown COP command');
        return;
      }

      context.copDef = copDef;
      this._copProcessor.parseCopCommand(copDef, operands, reg);
    }
  }

  private handleStackOrImpliedMode(mnemonic: string, reg: Registers): void {
    const stackOperations = new StackOperations(reg, this._blockReader);
    stackOperations.handleStackOperation(mnemonic);
  }

  private handleAbsoluteMode(
    mnemonic: string,
    xBank1: number | undefined,
    next: number,
    dataBank: number | undefined,
    operands: unknown[],
    registers: Registers,
    isIndexedIndirect: boolean = false
  ): void {
    let refLoc = this._dataReader.readUShort();

    const isPush = this.isPushInstruction(mnemonic);
    if (isPush) {
      refLoc++;
    }

    const isJump = isPush || isIndexedIndirect || this.isJumpInstruction(mnemonic);
    const resolvedBank = xBank1 
      ?? (isJump ? Address.resolveBank(this._dataReader.position, registers.mode) : dataBank) 
      ?? this._blockReader._root.config.defaultBank
      ?? 0x81;

    const addr = new Address(resolvedBank, refLoc, registers.mode, true);
    if (addr.isROM) {
      const wrapper = new LocationWrapper(addr.toLocation(), AddressType.Offset);
      if (mnemonic === 'JMP' && !isIndexedIndirect && this.markInsideJump(wrapper.location, registers, true)) {
        this._blockReader._referenceManager.tryAddStruct(this._dataReader.position, '~Code');
      } else if (isJump) {
        const type = isIndexedIndirect ? '&Code' : 'Code';
        const name = this._blockReader.noteType(wrapper.location, type, isPush, registers);
        if(mnemonic === 'JMP') this._blockReader._referenceManager.tryAddStruct(this._dataReader.position, '~Code');

        if (isPush) {
          operands.push(`&${name}-1`);
          return;
        }
      }
      operands.push(wrapper);
    } else {
      // PEA of a value that is not a ROM address (a constant): write the operand as encoded, not the return address + 1
      operands.push(isPush ? new Address(resolvedBank, refLoc - 1, registers.mode, true) : addr);
    }
  }

  /**
   * A branch, JMP or JML whose target lies inside the part being read goes to a place inside the same routine: the target
   * becomes a soft Branch, a label inside the routine and not a routine of its own, also where a RTL, JML or JMP
   * before it had only guessed a new routine (soft Code). The label keeps the name it had before. A hard type stays, and a JSL, a pointer or a handler address read later still makes it Code.
   * A JSL, pointer or handler address read after the part was read makes the reader read the part again
   * (BlockReader.reprocessReferencedRecords). Returns false when the target is outside the part or has a name of the
   * project, which leaves the old handling.
   */
  private markInsideJump(location: number, reg: Registers, jump: boolean = false): boolean {
    const part = this._blockReader._currentAsmBlock;
    if (!part || !AsmBlockUtils.isInside(part, location)) return false;
    const refs = this._blockReader._referenceManager;
    // a label named in the project (not made up by the reader) keeps the handling it had: it may be a routine of its own
    const named = refs.tryGetName(location);
    if (named.found && !named.isSoft && !/^code_[0-9A-F]{6}$/i.test(named.referenceName!.replace(/^.*_(code_)/i, '$1'))) return false;
    const struct = refs.tryGetStruct(location);
    if (struct.found && !(struct.isSoft && (struct.chunkType === 'Code' || struct.chunkType === 'Branch'))) {
      this._blockReader.updateRegisterState(location, reg);
      return true;
    }
    // the label keeps the name it had: patches of other projects refer to code_ names of jump targets
    if (jump ? !named.found || named.isSoft : !named.found && struct.found && struct.chunkType === 'Code') refs.nameTable.set(location, '~' + refs.createCodeLabel(location));
    refs.structTable.set(location, '~Branch');
    this._blockReader._insideJumps.add(location);
    this._blockReader.updateRegisterState(location, reg);
    return true;
  }

  private isJumpInstruction(mnemonic: string): boolean {
    return mnemonic[0] === 'J';
  }

  private isPushInstruction(mnemonic: string): boolean {
    return mnemonic[0] === 'P';
  }
} 