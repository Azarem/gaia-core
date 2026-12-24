import type { DbRoot } from '../../database/root';
import { expandCopParts, type CopDef } from '../../database/cop';
import { TypedNumber } from '../../types/operands';
import { Address, MemoryMapMode } from '../../types/addressing';
import type { ChunkFile } from '../../types/files';
import type { AsmBlock, Op } from '../../types/assembly';

/**
 * The bank a 2-byte pointer type names after `$`: `&Type$8` (the code that reads it has bank 08 fixed), `&Type$*B`
 * (that code takes the bank from the label, `#$*label`; 0B is where the original ROM has it) or `&Type$$` (the data
 * bank). undefined: no `$`, so the target is in the bank of the code.
 */
export type BankHint = { kind: 'fixed' | 'label'; bank: number } | { kind: 'data' };

export function parseBankHint(type: string): BankHint | undefined {
  const at = type.indexOf('$');
  if (at <= 0) return undefined;
  const text = type.substring(at + 1);
  if (text === '$') return { kind: 'data' };
  const match = /^(\*?)([0-9A-Fa-f]{1,2})$/.exec(text);
  if (!match) throw new Error(`Invalid bank in pointer type '${type}'`);
  return { kind: match[1] ? 'label' : 'fixed', bank: parseInt(match[2], 16) };
}

/**
 * The type of COP operand `index` (0 = first after the id). A command with `conditions` has several operand lists,
 * and a list part has as many items as the operands say: the first operand list that fits them gives the type.
 */
function copOperandType(cop: CopDef, op: Op, index: number): string | undefined {
  const values = op.operands.slice(1).map(o => o instanceof TypedNumber ? o.value : undefined);
  for (const parts of [cop.parts, ...(cop.conditions ?? []).map(condition => condition.parts)]) {
    const types = expandCopParts(parts, values);
    if (types) return types[index];
  }
  return undefined;
}

const hex = (bank: number): string => '$' + bank.toString(16).toUpperCase().padStart(2, '0');

/**
 * Collects the 2-byte references whose target ended up in a bank they cannot reach. Checked are JSR, JMP, branches
 * and COP operands, and, for a file that a patch freed with `?NOBANK`, every
 * other 2-byte reference between two files that shared a bank before.
 */
export class CrossBankCheck {
  public readonly errors: string[] = [];
  private readonly allowed: Set<string>;

  constructor(private readonly root: DbRoot) {
    this.allowed = new Set((root.config.allowCrossBank ?? []).map(label => label.toUpperCase()));
  }

  private bankOf(location: number): number {
    return Address.resolveBank(location, this.root.config.memoryMode) & 0x3F;
  }

  /** Same bank, and not from the upper half of a HiROM bank ($80+) into the lower half, which only $C0+ shows. */
  private reaches(from: number, to: number): boolean {
    if (this.bankOf(from) !== this.bankOf(to)) return false;
    if (this.root.config.memoryMode === MemoryMapMode.Lo) return true;
    return (from & 0x8000) === 0 || (to & 0x8000) !== 0 || ((this.root.config.bankMirror ?? 0) & 0x40) !== 0;
  }

  public check(source: AsmBlock, op: Op | undefined, operandIndex: number, label: string, target: AsmBlock | undefined, location: number): void {
    if (source.label && this.allowed.has(source.label.toUpperCase())) return;
    const freed = source.file?.freedBy ?? target?.file?.freedBy;
    const isCop = op?.mnem === 'COP';
    const isBranch = op?.mode === 'PCRelative' || op?.mode === 'PCRelativeLong';
    const isCall = op?.mnem === 'JSR' || op?.mnem === 'JMP';
    if (!isCop && !isCall && !isBranch) {
      // Data and other operands: their bank is not known. What `?NOBANK` can break is a pair that shared a bank before.
      // An immediate is half of an address whose bank is loaded elsewhere (#$&label with #$*label).
      if (!freed || op?.mode === 'Immediate') return;
      const before = (file: ChunkFile | undefined): number | undefined => file?.freedBank ?? file?.bank;
      if (before(source.file) === undefined || before(source.file) !== before(target?.file)) return;
    }

    let expected = this.bankOf(source.location);
    let reason = '';
    const type = isCop && op!.copDef ? copOperandType(op!.copDef, op!, operandIndex - 1) : undefined;
    const hint = type ? parseBankHint(type) : undefined;
    if (hint?.kind === 'label') return;
    // The command has the bank of the same label as another operand: ( ^label, &label )
    if (isCop && op!.operands.some(o => typeof o === 'string' && /^[\^*]/.test(o) && o.substring(1) === String(op!.operands[operandIndex]).substring(1))) return;
    if (hint?.kind === 'fixed') {
      expected = hint.bank & 0x3F;
      reason = ` (${type} of ${op!.copDef!.name})`;
      if (this.bankOf(location) === expected) return;
    } else if (hint?.kind === 'data') {
      // The data bank is not known here. It is that of the code (PHK, PLB), the default one, or one that was set for a
      // target that keeps its bank.
      if (this.reaches(source.location, location)) return;
      if (target?.file?.bank !== undefined && this.bankOf(location) === (target.file.bank & 0x3F)) return;
      expected = (this.root.config.defaultBank ?? 0x81) & 0x3F;
      reason = ` (${type} of ${op!.copDef!.name})`;
      if (this.bankOf(location) === expected) return;
    } else if (this.reaches(source.location, location)) {
      return;
    }

    const name = (block: AsmBlock | undefined, fallback: string): string =>
      block?.file && block.file.name !== block.label ? `${block.file.name}.${block.label ?? '(start)'}` : (block?.label ?? fallback);
    this.errors.push(
      `${name(source, '(start)')}: ${op ? op.mnem + ' ' : ''}&${name(target, label)} is in bank ${hex(this.bankOf(location))}, ` +
      `not in bank ${hex(expected)}${reason}${freed ? `; ${freed} removed a bank with ?NOBANK` : ''}`
    );
  }

  public throwIfAny(): void {
    if (!this.errors.length) return;
    const shown = this.errors.slice(0, 50);
    if (this.errors.length > shown.length) shown.push(`... and ${this.errors.length - shown.length} more`);
    throw new Error(
      `${this.errors.length} reference(s) to another bank with a 2-byte address:\n  ${shown.join('\n  ')}\n` +
      `Keep both files in one bank, use a 3-byte reference, or declare the bank in copdef.json (&Type$8, &Type$*8).`
    );
  }
}
