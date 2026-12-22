import type { ChunkFile } from '../../types/files';
import { RomProcessingConstants } from '../../types/constants';
import { dataRanges, halfPosition } from '../halves';

const PAGE = RomProcessingConstants.PAGE_SIZE;

/** The files of every package (files.json `package`), in their original order. */
export function groupPackages(files: ChunkFile[]): Map<string, ChunkFile[]> {
  const packages = new Map<string, ChunkFile[]>();
  for (const file of files) {
    if (!file.package || !file.size) continue;
    const list = packages.get(file.package);
    if (list) list.push(file); else packages.set(file.package, [file]);
  }
  for (const [name, list] of packages) {
    list.sort((a, b) => a.originalLocation! - b.originalLocation!);
    const half = list[0].originalLocation! & PAGE;
    const other = list.find(f => (f.originalLocation! & PAGE) !== half);
    if (other) throw new Error(`Package ${name}: ${other.name} is in the other half of its bank than ${list[0].name}`);
  }
  return packages;
}

/**
 * Places the files of a package one after another from the start of the first one. Up to and including the first file
 * with another size, each keeps its original location. Those after it follow at the next even address: sound loaders
 * read words, and one that crossed the end of a bank would be read wrong. A file that is not `split` and does not fit
 * into the rest of a bank half goes to the next bank.
 */
export function placePackage(name: string, files: ChunkFile[]): void {
  let next: number | undefined;
  for (const file of files) {
    let start = next ?? file.originalLocation!;
    if (!file.split && (start & (PAGE - 1)) + file.size > PAGE && !(next === undefined && file.crossPage && file.size === file.originalSize)) {
      if (file === files[0] || file.size > PAGE) throw new Error(`Package ${name}: ${file.name} does not fit into one half of a bank`);
      start = (start & ~0xFFFF) + 0x10000 + (start & PAGE);
    }
    file.location = start;
    if (next !== undefined || file.size !== file.originalSize) {
      const ranges = dataRanges(start, file.size, file.split);
      next = ranges[ranges.length - 1][1];
      next += next & 1;
      if (!(next & (PAGE - 1))) next += PAGE;
    }
  }
}

/**
 * Rewrites the offset tables (files.json `offsetTable`) for the new locations. A table still holds the offsets of the
 * original ROM: each is followed to the file it pointed into, and written for the place that file has now. The size
 * next to it is replaced when the file has another size.
 */
export function updateOffsetTables(packages: Map<string, ChunkFile[]>): void {
  for (const [name, files] of packages) {
    for (const file of files) {
      const table = file.offsetTable;
      if (!table) continue;
      const where = `Package ${name}: offset table of ${file.name}`;
      const { start = 0, count, stride, size, bigEndian = false } = table;
      if (!file.rawData || file.compressed !== undefined) throw new Error(`${where}: the file has to be uncompressed data`);
      if (start + (count - 1) * stride + Math.max(4, (size ?? 0) + 2) > file.rawData.length) throw new Error(`${where}: the file ends before the table does`);

      const data = file.rawData = new Uint8Array(file.rawData);
      const view = new DataView(data.buffer);
      const oldBase = halfPosition(file.originalLocation!), newBase = halfPosition(file.location);
      for (let i = 0; i < count; i++) {
        const at = start + i * stride;
        const position = oldBase + view.getUint32(at, !bigEndian);
        const target = files.find(f => {
          const first = halfPosition(f.originalLocation!);
          return first <= position && position < first + f.originalSize!;
        });
        if (!target) throw new Error(`${where}: entry ${i} points at no file of the package`);
        const inside = position - halfPosition(target.originalLocation!);
        view.setUint32(at, halfPosition(target.location) + inside - newBase, !bigEndian);
        if (size !== undefined && inside === 0 && target.size !== target.originalSize) {
          if (target.size > 0xFFFF) throw new Error(`${where}: ${target.name} is larger than 65535 bytes`);
          view.setUint16(at + size, target.size, !bigEndian);
        }
      }
    }
  }
}
