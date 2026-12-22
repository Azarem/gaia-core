import { RomProcessingConstants } from '../types/constants';

/**
 * HiROM data that keeps to one half of each 64 KB bank ($0000-$7FFF or $8000-$FFFF) and goes on in the same half of
 * the next bank (files.json `split` and `package`).
 */
const PAGE = RomProcessingConstants.PAGE_SIZE;

/** Position of a location when only one half of every bank is counted. */
export const halfPosition = (location: number): number => (location >> 16) * PAGE + (location & (PAGE - 1));

/** Size of the data from start to end (exclusive), both in the same half. */
export function splitSize(start: number, end: number): number {
  const last = end - 1;
  if (last < start || (start & PAGE) !== (last & PAGE)) {
    throw new Error(`Split range ${start}-${end} does not start and end in the same half of a bank`);
  }
  return halfPosition(last) - halfPosition(start) + 1;
}

/** The [start, end) ranges that `size` bytes from `start` take up; one range unless the data is split. */
export function dataRanges(start: number, size: number, split?: boolean): [number, number][] {
  if (!split) return [[start, start + size]];
  const ranges: [number, number][] = [];
  while (size > 0) {
    const length = Math.min(size, PAGE - (start & (PAGE - 1)));
    ranges.push([start, start + length]);
    size -= length;
    start += length + PAGE;
  }
  return ranges;
}
