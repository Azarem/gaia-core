/**
 * Interface for compression providers
 */
export interface ICompressionProvider {
  /**
   * The game has no way to read this data unpacked (no zero-compression header), so it is packed on rebuild even with
   * config.uncompress.
   */
  readonly alwaysPacked?: boolean;

  /**
   * Expand (decompress) data
   * @param srcData Source data buffer
   * @param srcPosition Starting position in source data
   * @param srcLen Length of source data to process
   * @returns Expanded data
   */
  expand(srcData: Uint8Array, srcPosition?: number, srcLen?: number): Uint8Array;

  /**
   * Compact (compress) data
   * @param srcData Source data to compress
   * @returns Compressed data
   */
  compact(srcData: Uint8Array, srcPosition?: number, srcLen?: number): Uint8Array;
}
