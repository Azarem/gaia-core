import { type ICompressionProvider } from '../types/compression';

/**
 * Run-length compression of 16-bit words, used for the room maps of Brain Lord.
 *
 * Packed word (little-endian): bits 0-8 the value, bits 9-15 how many more times it is repeated (0-127).
 * There is no header and no end mark: the game stops when it has read as many cells as a map has.
 * Expanded, each cell is a little-endian word (0-511).
 */
export class WordRLE implements ICompressionProvider {
  public static readonly VALUE_MASK = 0x1FF;
  public static readonly COUNT_SHIFT = 9;
  public static readonly MAX_RUN = 128;

  public readonly alwaysPacked = true;

  public expand(srcData: Uint8Array, srcPosition: number = 0, srcLen: number = srcData.length - srcPosition): Uint8Array {
    if (srcLen & 1) throw new Error(`WordRLE: odd length ${srcLen} at ${srcPosition}`);
    const out: number[] = [];
    for (let pos = srcPosition; pos < srcPosition + srcLen; pos += 2) {
      const word = srcData[pos] | (srcData[pos + 1] << 8);
      const value = word & WordRLE.VALUE_MASK;
      for (let n = (word >> WordRLE.COUNT_SHIFT) + 1; n > 0; n--) out.push(value & 0xFF, value >> 8);
    }
    return new Uint8Array(out);
  }

  /** Always takes the longest run, as the original maps do. */
  public compact(srcData: Uint8Array, srcPosition: number = 0, srcLen: number = srcData.length - srcPosition): Uint8Array {
    if (srcLen & 1) throw new Error(`WordRLE: odd length ${srcLen}`);
    const out: number[] = [];
    const stop = srcPosition + srcLen;
    const read = (pos: number) => srcData[pos] | (srcData[pos + 1] << 8);
    for (let pos = srcPosition; pos < stop;) {
      const value = read(pos);
      if (value > WordRLE.VALUE_MASK) throw new Error(`WordRLE: value ${value} at byte ${pos - srcPosition} is over ${WordRLE.VALUE_MASK}`);
      let run = 1;
      while (run < WordRLE.MAX_RUN && pos + run * 2 < stop && read(pos + run * 2) === value) run++;
      const word = value | ((run - 1) << WordRLE.COUNT_SHIFT);
      out.push(word & 0xFF, word >> 8);
      pos += run * 2;
    }
    return new Uint8Array(out);
  }
}
