import { AddressType } from './addressing';

/**
 * Location wrapper for additional metadata
 * Converted from GaiaLib/Types/LocationWrapper.cs
 */
export class LocationWrapper {
  public location: number;
  public type: AddressType;
  /**
   * The 24-bit SNES address exactly as the ROM encoded it (bank byte included), when the reference carried a
   * bank byte. Lets the extractor keep the bank mirror the game used ($00-$3F, $80-$BF or $C0-$FF all reach
   * the same ROM byte) where the rebuild writer would otherwise pick another one.
   */
  public snes?: number;

  constructor(location: number, type: AddressType, snes?: number) {
    this.location = location;
    this.type = type;
    this.snes = snes;
  }
}
