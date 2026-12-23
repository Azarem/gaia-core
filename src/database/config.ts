//import { AddressingMode } from '../types/addressing';
import { BinType } from '../types/resources';
import type { DbEntryPoint } from './entrypoints';
import type { DbPath } from './paths';
import { CpuMode, MemoryMapMode } from '../types';

/**
 * Database configuration
 * Converted from GaiaLib/Database/DbConfig.cs
 */
export interface DbConfig {
  sfxLocation: number;
  sfxCount: number;
  sfxType: string;
  sfxPack: string;
  //accentMap: string[];
  compression: string;
  uncompress: boolean;
  /**
   * Opt-in: extraction also writes every packed file as the ROM stores it (`<name>.<ext>.packed`), and the rebuild
   * writes those bytes back unchanged while the unpacked file still expands from them, instead of packing it again.
   * With `uncompress` the rebuild leaves the packed files alone; they are there for the byte-exact test.
   * Gives the original bytes for unchanged assets when the packer does not reproduce the original one.
   */
  keepPacked?: boolean;
  //asmFormats: Record<AddressingMode, string>;
  entryPoints: DbEntryPoint[];
  memoryMode: MemoryMapMode;
  cpuMode: CpuMode;
  chipset: number;
  ramSize: number;
  defaultBank?: number;
  /** @deprecated Reads `OddLocation` pointers where the module has no `oddLocation` */
  oddLocationBase?: number;
  /** @deprecated See `oddLocationBase` */
  oddLocationSpan?: number;
  emitLineTracking?: boolean;
  /** Opt-in: every file and block whose rebuilt size equals its original size stays at its original location; the others are packed into the space left. */
  pinnedLayout?: boolean;
  /**
   * Opt-in: the bank mirror of references without a `.bXX` suffix: 0x00, 0x40, 0x80 or 0xC0. config.json has it as the
   * hex digits of the suffix ("C0"). Default: $80+ in FastROM, $00+ in SlowROM. Also turns the suffix on for `^label`.
   */
  bankMirror?: number;
  /** Labels whose code may refer to another bank with a 2-byte address without failing the rebuild (unused code). */
  allowCrossBank?: string[];
  /**
   * Opt-in: value of the D register for all code, so that direct page operands are named after the mnemonic at
   * D + operand (written `$D_name`). A block or part can set its own (`direct`, `index` in blocks.json).
   */
  directPage?: number;
} 