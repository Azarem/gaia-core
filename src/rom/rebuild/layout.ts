import { RomProcessingConstants } from '../../types/constants';
import { ChunkFile } from '../../types/files';
import { MemoryMapMode } from '../../types/addressing';
import type { DbConfig } from '../../database/config';
import type { DbRoot } from '../../database/root';
import { BinType } from '../../types/resources';
import { dataRanges } from '../halves';
import { groupPackages, placePackage } from './packages';

/**
 * ROM layout planner
 * Converted from ext/GaiaLib/Rom/Rebuild/RomLayout.cs
 */
export class RomLayout {
  private static readonly MIN_ACCEPTED_REMAINING = 0x20;

  public readonly unmatchedFiles: ChunkFile[];
  private readonly bestResult: number[] = new Array(0x200).fill(0);
  private readonly bestSample: number[] = new Array(0x200).fill(0);

  private currentBank = 0;
  private currentUpper = false;
  private bestDepth = 0;
  private bestOffset = 0;
  private bestRemain = 0;
  private root: DbRoot;
  private config: DbConfig;
  private sfxPackType: string;
  public readonly srcFiles: ChunkFile[] = [];
  public readonly sfxFiles: ChunkFile[] = [];

  constructor(files: ChunkFile[], root: DbRoot) {
    this.root = root;
    this.config = root.config;
    this.sfxPackType = root.config.sfxPack ?? root.config.sfxType;
    this.srcFiles = files;
    this.sfxFiles = this.sfxPackType !== 'Individual' ? files.filter(x => x.type.type === 'Sound')
      .sort((a, b) => {
        const aId = parseInt(a.name.substring(a.name.length - 2, a.name.length), 16);
        const bId = parseInt(b.name.substring(b.name.length - 2, b.name.length), 16);
        return aId - bId;
      }) : [];
      
    // Filter out zero-size files and order: assembly first, then by size desc
    this.unmatchedFiles = files.filter(x => (x.size || 0) > 0)
      .filter(x => this.sfxPackType === 'Individual' || x.type.type !== 'Sound')
      .sort((a, b) => {
        const aAsm = a.rawData ? 1 : 0;
        const bAsm = b.rawData ? 1 : 0;
        if (aAsm !== bAsm) return aAsm - bAsm;
        if (b.size !== a.size) return b.size - a.size;
        if (a.location !== b.location) return a.location - b.location;
        return a.name.localeCompare(b.name);
      });
  }

  public organize(): number {
    if (this.config.pinnedLayout) return this.organizePinned(false);
    // packages and files across a page: placed by organizePinned in its free mode
    if (this.unmatchedFiles.some(x => x.package || x.crossPage)) return this.organizePinned(true);
    let stripeSfx = false;
    let page: number;
    const maxPages = this.config.memoryMode === MemoryMapMode.Hi ? 0x80 
      : this.config.memoryMode === MemoryMapMode.ExHi ? 0x100
      : 0x40;
    for (page = 0; page < maxPages; page++) {
      if (this.unmatchedFiles.length === 0) break;
      let start = page << 15; // 0x8000 per page
      let remain = RomProcessingConstants.PAGE_SIZE;
      
      if(start <= this.config.sfxLocation && start + remain > this.config.sfxLocation) {
        const gap = this.config.sfxLocation - start;
        //if(gap) do something

        if(this.sfxPackType === 'Sequential') {
          let offset = 0;
          for(const file of this.sfxFiles) {
            file.location = start + offset;
            console.log(`  ${file.location.toString(16).toUpperCase().padStart(6, '0')}: ${file.name}`);
            offset += file.size;
            if(offset & RomProcessingConstants.PAGE_SIZE) {
              offset &= 0x7FFF;
              console.log(`Page ${start.toString(16).toUpperCase().padStart(6, '0')} matched with SFX files 0 remaining`);
              start += RomProcessingConstants.PAGE_SIZE;
              page++;
            }
          }
          console.log(`Page ${start.toString(16).toUpperCase().padStart(6, '0')} matched with SFX files ${remain} remaining`);
          start += offset;
          remain = RomProcessingConstants.PAGE_SIZE - offset;
        } else if(this.sfxPackType === 'Striped') {
          stripeSfx = true;
        }
      }

      if ((page === 0 && this.config.memoryMode === MemoryMapMode.Lo) ||
          (page === 1 && this.config.memoryMode === MemoryMapMode.Hi)) {
        remain -= RomProcessingConstants.SNES_HEADER_SIZE;
      }

      if(stripeSfx) {
        let offset = 0;
        while(remain > 0 && this.sfxFiles.length) {
          const file = this.sfxFiles.shift();
          if(!file) continue;
          file.location = start + offset;
          console.log(`  ${file.location.toString(16).toUpperCase().padStart(6, '0')}: ${file.name}`);
          offset += file.size;
          if(offset & RomProcessingConstants.PAGE_SIZE) {
            offset &= 0x7FFF;
            console.log(`Page ${start.toString(16).toUpperCase().padStart(6, '0')} matched with SFX files 0 remaining`);
            start += RomProcessingConstants.PAGE_SIZE;
            page++;

            if(offset) {
              const newFile = new ChunkFile(Object.values(this.root.fileTypes).find(x => x.type === BinType.Binary)!, file.name + "_2", 0, 0);
              const end = file.rawData!.length - offset;
              newFile.rawData = file.rawData!.slice(end);
              newFile.size = newFile.rawData.length;
              this.sfxFiles.unshift(newFile);
              this.srcFiles.push(newFile);
              file.sizeHeader = file.rawData!.length;
              file.rawData = file.rawData!.slice(0, end);
              file.size -= offset;
              offset = 0;
            }
            remain = RomProcessingConstants.PAGE_SIZE;
            break;
          } else {
            remain -= file.size;
          }
        }
        start += offset;
        if(!this.sfxFiles.length) {
          stripeSfx = false;
        }

      }
      
      this.currentUpper = this.config.memoryMode === MemoryMapMode.Lo || (page & 1) !== 0;
      this.currentBank = this.config.memoryMode === MemoryMapMode.Lo ? page : (page >> 1);
      this.bestDepth = 0;
      this.bestRemain = remain;
      this.bestOffset = 0;

      // Pass 1: assembly preferred in upper banks
      this.testDepth(0, this.bestDepth, this.bestRemain, true);

      // Pass 2: if upper, also try binary-only fill
      //if (this.currentUpper) {
      this.bestOffset = this.bestDepth;
      this.testDepth(0, this.bestDepth, this.bestRemain, false);
      //}

      // Assign positions for best selection
      let position = start;
      for (let i = 0; i < this.bestDepth;) {
        const file = this.unmatchedFiles[this.bestResult[i++]];
        file.location = position;
        console.log(`  ${position.toString(16).toUpperCase().padStart(6, '0')}: ${file.name}`);
        position += file.size;
      }

      console.log(`Page ${start.toString(16).toUpperCase().padStart(6, '0')} matched with ${this.bestDepth} files ${this.bestRemain} remaining`);
      // Commit: remove placed files from queue
      this.commitPage();
    }

    if (this.unmatchedFiles.length > 0) {
      const names = this.unmatchedFiles.map(x => x.name).join('\r\n');
      throw new Error(`Unable to match ${this.unmatchedFiles.length} files\r\n${names}`);
    }

    return page;
  }

  /**
   * config.pinnedLayout (opt-in): a file or block whose size is unchanged keeps its original location
   * (files.json start, or a block's first part); a file may span a 32 KB page boundary there only when
   * files.json marks it crossPage. Everything else is packed, page by page, into the space left between
   * the pinned ranges, with the same search as organize().
   * File packages go first. One that has grown takes the space after it: what was there is packed elsewhere.
   *
   * `free` (no pinnedLayout, a project with packages or crossPage files): only what has to run over the end of a page keeps
   * its original location: a `split` file of a package and a crossPage file. Every other file of a package is packed like any
   * file, into the half of a bank its package uses; the offset tables are written for the places they get
   * (updateOffsetTables), so the files of a package need not stay together or in order.
   */
  private organizePinned(free: boolean): number {
    const PAGE = RomProcessingConstants.PAGE_SIZE;
    const maxPages = this.config.memoryMode === MemoryMapMode.Hi ? 0x80
      : this.config.memoryMode === MemoryMapMode.ExHi ? 0x100
      : 0x40;

    // Ranges no packed file may use: the internal header, then every pinned file
    const reserved: [number, number][] = [];
    const header = this.config.memoryMode === MemoryMapMode.Lo ? PAGE
      : this.config.memoryMode === MemoryMapMode.Hi ? 2 * PAGE : 0;
    if (header) reserved.push([header - RomProcessingConstants.SNES_HEADER_SIZE, header]);

    // Packed sfx have no files.json entry: they go back where extraction read them, from sfxLocation in id order
    if (this.sfxFiles.length) {
      const ranges = this.placePinnedSfx();
      if (ranges.some(([start, end]) => end > maxPages * PAGE || reserved.some(([a, b]) => start < b && end > a))) {
        throw new Error('Packed sfx overlap the internal header or run past the end of the ROM');
      }
      reserved.push(...ranges);
      console.log(`Pinned sfx: ${this.sfxFiles.length} files from ${this.config.sfxLocation.toString(16).toUpperCase().padStart(6, '0')}`);
    }

    const pinned = new Set<ChunkFile>();
    const packages = groupPackages(this.unmatchedFiles);
    for (const [name, files] of packages) {
      if (this.config.memoryMode === MemoryMapMode.Lo) throw new Error(`Package ${name}: file packages are for HiROM`);
      if (free) {
        for (const f of files) {
          const ranges = dataRanges(f.originalLocation!, f.size, f.split);
          if (ranges.length === 1 && (ranges[0][0] >> 15) === ((ranges[0][1] - 1) >> 15)) { f.upper = (f.originalLocation! & PAGE) !== 0; continue; }
          if (ranges.some(([start, end]) => end > maxPages * PAGE || reserved.some(([a, b]) => start < b && end > a))) {
            throw new Error(`Package ${name}: no room for ${f.name} at ${f.originalLocation!.toString(16).toUpperCase().padStart(6, '0')}`);
          }
          f.location = f.originalLocation!;
          reserved.push(...ranges);
          pinned.add(f);
        }
        continue;
      }
      placePackage(name, files);
      for (const f of files) {
        const ranges = dataRanges(f.location, f.size, f.split);
        if (ranges.some(([start, end]) => end > maxPages * PAGE || reserved.some(([a, b]) => start < b && end > a))) {
          throw new Error(`Package ${name}: no room for ${f.name} at ${f.location.toString(16).toUpperCase().padStart(6, '0')}`);
        }
        reserved.push(...ranges);
        pinned.add(f);
      }
    }

    if (free) {
      // it runs on into the next page: a size of its own leaves a gap or an overlap there
      const changed = this.unmatchedFiles.find(f => f.crossPage && !f.package && f.originalLocation !== undefined && f.originalSize !== f.size);
      if (changed) throw new Error(`${changed.name} is crossPage and has another size than in the ROM (${changed.size}, was ${changed.originalSize}): it cannot keep its place`);
    }
    const candidates = this.unmatchedFiles
      .filter(f => !f.package && f.originalLocation !== undefined && f.originalSize === f.size && (!free || f.crossPage))
      .sort((a, b) => a.originalLocation! - b.originalLocation!);
    const displaced: string[] = [];
    for (const f of candidates) {
      const start = f.originalLocation!;
      const ranges = dataRanges(start, f.size, f.split);
      if (!f.crossPage && ranges.some(([a, b]) => (a >> 15) !== ((b - 1) >> 15))) continue;
      if (ranges.some(([start, end]) => reserved.some(([a, b]) => start < b && end > a))) {
        displaced.push(f.name);
        continue;
      }
      f.location = start;
      pinned.add(f);
      reserved.push(...ranges);
    }
    reserved.sort((a, b) => a[0] - b[0]);
    const maxEnd = reserved.reduce((m, r) => Math.max(m, r[1]), 0);
    const rest = this.unmatchedFiles.filter(f => !pinned.has(f));
    this.unmatchedFiles.splice(0, this.unmatchedFiles.length, ...rest);
    console.log(`Pinned layout: ${pinned.size} files at their original location, ${rest.length} to place`);
    if (free) console.log('  free layout: only files that run over the end of a page keep their place');
    if (packages.size && displaced.length) console.log(`  moved, their place is taken: ${displaced.join(', ')}`);

    let page: number;
    for (page = 0; page < maxPages; page++) {
      const pageStart = page * PAGE, pageEnd = pageStart + PAGE;
      if (this.unmatchedFiles.length === 0 && pageStart >= maxEnd) break;
      if (this.unmatchedFiles.length === 0) continue;

      this.currentUpper = this.config.memoryMode === MemoryMapMode.Lo || (page & 1) !== 0;
      this.currentBank = this.config.memoryMode === MemoryMapMode.Lo ? page : (page >> 1);

      // free gaps of this page between the reserved ranges
      let pos = pageStart;
      const gaps: [number, number][] = [];
      for (const [a, b] of reserved) {
        if (b <= pos || a >= pageEnd) continue;
        if (a > pos) gaps.push([pos, a]);
        pos = Math.max(pos, b);
      }
      if (pos < pageEnd) gaps.push([pos, pageEnd]);

      for (const [gapStart, gapEnd] of gaps) {
        if (this.unmatchedFiles.length === 0) break;
        this.bestDepth = 0;
        this.bestRemain = gapEnd - gapStart;
        this.bestOffset = 0;
        this.testDepth(0, this.bestDepth, this.bestRemain, true);
        this.bestOffset = this.bestDepth;
        this.testDepth(0, this.bestDepth, this.bestRemain, false);

        let position = gapStart;
        for (let i = 0; i < this.bestDepth;) {
          const file = this.unmatchedFiles[this.bestResult[i++]];
          file.location = position;
          console.log(`  ${position.toString(16).toUpperCase().padStart(6, '0')}: ${file.name}`);
          position += file.size;
        }
        if (this.bestDepth) console.log(`Gap ${gapStart.toString(16).toUpperCase().padStart(6, '0')} matched with ${this.bestDepth} files ${this.bestRemain} remaining`);
        this.commitPage();
      }
    }

    if (this.unmatchedFiles.length > 0) {
      const names = this.unmatchedFiles.map(x => x.name).join('\r\n');
      throw new Error(`Unable to match ${this.unmatchedFiles.length} files\r\n${names}`);
    }

    return Math.max(page, Math.ceil(maxEnd / PAGE));
  }

  /**
   * Lays the packed sfx out from config.sfxLocation in id order, as extraction reads them:
   * Sequential runs straight on; Striped skips the other half of the bank when it crosses a page,
   * so a file that crosses is split there and its remainder becomes a Binary file of its own.
   * Unchanged sfx land on their original bytes. Returns the ranges they take.
   */
  private placePinnedSfx(): [number, number][] {
    const PAGE = RomProcessingConstants.PAGE_SIZE;
    const ranges: [number, number][] = [];
    let pos = this.config.sfxLocation;
    let runStart = pos;
    const queue = [...this.sfxFiles];
    while (queue.length) {
      const file = queue.shift()!;
      file.location = pos;
      console.log(`  ${pos.toString(16).toUpperCase().padStart(6, '0')}: ${file.name}`);
      const pageEnd = (Math.floor(pos / PAGE) + 1) * PAGE;
      const over = pos + file.size - pageEnd;
      if (this.sfxPackType === 'Striped' && over > 0 && file.rawData) {
        const binType = Object.values(this.root.fileTypes).find(x => x.type === BinType.Binary)!;
        const tail = new ChunkFile(binType, file.name + '_2', 0, 0);
        const end = file.rawData.length - over;
        tail.rawData = file.rawData.slice(end);
        tail.size = tail.rawData.length;
        this.srcFiles.push(tail);
        queue.unshift(tail);
        file.sizeHeader = file.rawData.length;
        file.rawData = file.rawData.slice(0, end);
        file.size -= over;
        ranges.push([runStart, pageEnd]);
        pos = runStart = pageEnd + PAGE;
        continue;
      }
      pos += file.size;
    }
    ranges.push([runStart, pos]);
    return ranges;
  }

  private testDepth(startIndex: number, depth: number, remain: number, asmMode: boolean): boolean {
    for (let fileIndex = startIndex; fileIndex < this.unmatchedFiles.length; fileIndex++) {
      const file = this.unmatchedFiles[fileIndex];

      const fileSize = file.size || 0;
      if (fileSize > remain) continue;

      const isUpper = file.upper ?? (file.type.isPatch || file.type.isBlock ? true : this.currentUpper);

      if(isUpper !== this.currentUpper) continue;

      // Assembly preference and constraints
      if (file.parts) {
        if (!asmMode) {
          if (file.bank !== undefined) continue;
        } else if (file.bank !== this.currentBank) {
          continue;
        }
      } else if (asmMode) {
        continue;
      }

      // Skip if already selected in first pass window
      let inList = false;
      for (let y = this.bestOffset; --y >= 0;) {
        if (this.bestResult[y] === fileIndex) {
          inList = true;
          break;
        }
      }
      if (inList) continue;

      // Try this file at current depth
      this.bestSample[depth] = fileIndex;
      const newRemain = remain - fileSize;

      if (newRemain < this.bestRemain) {
        this.bestRemain = newRemain;
        this.bestDepth = depth + 1;
        for (let i = this.bestOffset; i < this.bestDepth; i++) {
          this.bestResult[i] = this.bestSample[i];
        }
      }

      // Bank-bound assembly is placed in full: it has no other page to go to (a bank filled to the byte, as RS1's bank $18)
      if (newRemain < RomLayout.MIN_ACCEPTED_REMAINING && !asmMode) return true;

      if (this.testDepth(fileIndex + 1, depth + 1, newRemain, asmMode)) return true;
    }
    return true;
  }

  private commitPage(): void {
    if (this.bestOffset > 0) {
      for (let i = this.bestDepth; --i >= 0;) {
        let lastY = 0;
        let lastX = 0;
        let y = 0;
        for (let x = this.bestDepth; --x >= 0;) {
          y = this.bestResult[x];
          if (y > lastY) {
            lastY = y;
            lastX = x;
          }
        }
        this.bestResult[lastX] = 0;
        this.unmatchedFiles.splice(lastY, 1);
      }
    } else {
      for (let i = this.bestDepth; --i >= 0;) {
        this.unmatchedFiles.splice(this.bestResult[i], 1);
      }
    }
  }
}



