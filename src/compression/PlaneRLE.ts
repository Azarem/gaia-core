import { type ICompressionProvider } from '../types/compression';

/**
 * The world-map compression of Romancing SaGa (SFC): a 576-cell tilemap (1,152 bytes, little-endian words) packed as
 * bit planes of the high bytes and a byte run-length code. The decoder is the game's $00:8CB4. Sections, in order:
 *   1. byte RLE of 72 bytes: each bit, most significant first, is bit 7 of one cell's high byte
 *   2. byte RLE of 72 bytes: bit 6 of the high bytes
 *   3. nibble codes, high nibble first, for bits 2-4 of the high bytes: `0vvv` is one cell of v, `1vvv` then three
 *      nibbles (a 12-bit count, high first) is v that many times; a byte left half-used is skipped
 *   4. byte RLE of 72 bytes: bit 0 of the high bytes
 *   5. byte RLE of 576 bytes: the low bytes
 * Byte RLE: a byte b; when the next byte is b too, a count byte follows and b stands count times (0 = 256). When one
 * byte is left to fill, the next byte is a literal (no pair check). Bits 1 and 5 of the high bytes are not stored.
 * Every map in the ROM is followed by one 0 byte that the game does not read; `compact` writes it too.
 * The encoder takes byte runs of 2 or more and nibble runs of 4 or more, as the original maps do.
 */
export class PlaneRLE implements ICompressionProvider {
  public static readonly CELLS = 576;
  public static readonly MIN_NIBBLE_RUN = 4;

  public readonly alwaysPacked = true;

  public expand(srcData: Uint8Array, srcPosition: number = 0, srcLen: number = srcData.length - srcPosition): Uint8Array {
    const stop = srcPosition + srcLen;
    let p = srcPosition;
    const read = () => { if (p >= stop) throw new Error(`PlaneRLE: data ends early at ${p}`); return srcData[p++]; };
    const out = new Uint8Array(PlaneRLE.CELLS * 2);
    const rle = (n: number) => {
      const o: number[] = [];
      while (o.length < n) {
        const b = read();
        let run = 1;
        if (n - o.length > 1 && p < stop && srcData[p] === b) { p++; run = read() || 256; }
        for (let k = 0; k < run && o.length < n; k++) o.push(b);
      }
      return o;
    };
    const plane = (bytes: number[], shift: number) =>
      bytes.forEach((b, i) => { for (let k = 0; k < 8; k++) out[(i * 8 + k) * 2 + 1] |= ((b >> (7 - k)) & 1) << shift; });
    plane(rle(72), 7);
    plane(rle(72), 6);
    let high = true;
    const nibble = () => { if (high) { high = false; if (p >= stop) throw new Error('PlaneRLE: data ends early'); return srcData[p] >> 4; } high = true; return read() & 15; };
    for (let cell = 0; cell < PlaneRLE.CELLS;) {
      const n = nibble();
      const count = n & 8 ? ((nibble() << 8) | (nibble() << 4) | nibble()) : 1;
      if (count === 0 || cell + count > PlaneRLE.CELLS) throw new Error(`PlaneRLE: a run of ${count} at cell ${cell}`);
      for (let k = 0; k < count; k++) out[cell++ * 2 + 1] |= (n & 7) << 2;
    }
    if (!high) p++;
    plane(rle(72), 0);
    rle(PlaneRLE.CELLS).forEach((b, i) => { out[i * 2] |= b; });
    return out;
  }

  public compact(srcData: Uint8Array, srcPosition: number = 0, srcLen: number = srcData.length - srcPosition): Uint8Array {
    if (srcLen !== PlaneRLE.CELLS * 2) throw new Error(`PlaneRLE: a map is ${PlaneRLE.CELLS * 2} bytes, not ${srcLen}`);
    const at = (cell: number, hi: number) => srcData[srcPosition + cell * 2 + hi];
    for (let c = 0; c < PlaneRLE.CELLS; c++) if (at(c, 1) & 0x22) throw new Error(`PlaneRLE: cell ${c} uses bit 1 or 5 of its high byte, which the format does not store`);
    const out: number[] = [];
    const rle = (vals: number[]) => {
      for (let i = 0; i < vals.length;) {
        let j = i;
        while (j < vals.length && vals[j] === vals[i] && j - i < 256) j++;
        if (j - i === 1 || vals.length - i === 1) out.push(vals[i]); else out.push(vals[i], vals[i], (j - i) & 0xFF);
        i = j;
      }
    };
    const plane = (shift: number) => {
      const bytes: number[] = [];
      for (let i = 0; i < 72; i++) { let v = 0; for (let k = 0; k < 8; k++) v = (v << 1) | ((at(i * 8 + k, 1) >> shift) & 1); bytes.push(v); }
      return bytes;
    };
    rle(plane(7));
    rle(plane(6));
    const nibbles: number[] = [];
    const mid = (c: number) => (at(c, 1) >> 2) & 7;
    for (let i = 0; i < PlaneRLE.CELLS;) {
      let j = i;
      while (j < PlaneRLE.CELLS && mid(j) === mid(i) && j - i < 0xFFF) j++;
      const run = j - i;
      if (run >= PlaneRLE.MIN_NIBBLE_RUN) nibbles.push(8 | mid(i), run >> 8, (run >> 4) & 15, run & 15);
      else for (let k = 0; k < run; k++) nibbles.push(mid(i));
      i = j;
    }
    for (let i = 0; i < nibbles.length; i += 2) out.push((nibbles[i] << 4) | (nibbles[i + 1] ?? 0));
    rle(plane(0));
    const low: number[] = [];
    for (let c = 0; c < PlaneRLE.CELLS; c++) low.push(at(c, 0));
    rle(low);
    out.push(0);
    return new Uint8Array(out);
  }
}
