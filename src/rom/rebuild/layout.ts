import { RomProcessingConstants } from '../../types/constants';
import { ChunkFile } from '../../types/files';
import { MemoryMapMode } from '../../types/addressing';
import type { DbConfig } from '../../database/config';
import type { DbRoot } from '../../database/root';
import { dataRanges } from '../halves';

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
  /** The files of each chain (files.json `chain`): those files.json lists in its order, then added ones by name */
  public readonly chains = new Map<string, ChunkFile[]>();

  constructor(files: ChunkFile[], root: DbRoot) {
    this.root = root;
    this.config = root.config;
    const order = new Map(root.files.map((f, i) => [f.name, i]));
    // A file that files.json does not list (added by a project) joins the chain whose files.json entries share its
    // folder (`<group>/<scene>`), so a new record goes on the end of the list the loader walks.
    const chainFolders = new Map<string, string>();
    for (const f of root.files) if (f.chain && f.group) chainFolders.set('/' + [f.group, f.scene].filter(Boolean).join('/'), f.chain);
    for (const file of files) {
      if (!file.chain && file.folder && !order.has(file.name) && !file.type.isBlock && !file.type.isPatch)
        for (const [folder, chain] of chainFolders) if (file.folder.endsWith(folder)) file.chain = chain;
      if (!file.chain) continue;
      const chain = this.chains.get(file.chain) ?? [];
      chain.push(file);
      this.chains.set(file.chain, chain);
    }
    const rank = (f: ChunkFile) => order.get(f.name) ?? Infinity;
    for (const chain of this.chains.values()) chain.sort((a, b) => rank(a) - rank(b) || (rank(a) === Infinity ? a.name.localeCompare(b.name) : 0));

    // Filter out zero-size files and order: assembly first, then by size desc
    this.unmatchedFiles = files.filter(x => (x.size || 0) > 0)
      .filter(x => !x.chain)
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
    // files across a page, and split files larger than a page: placed by organizePinned in its free mode
    const PAGE_SIZE = RomProcessingConstants.PAGE_SIZE;
    if (this.unmatchedFiles.some(x => x.crossPage || (x.split && x.size > PAGE_SIZE))) return this.organizePinned(true);
    let page: number;
    const maxPages = this.config.memoryMode === MemoryMapMode.Hi ? 0x80 
      : this.config.memoryMode === MemoryMapMode.ExHi ? 0x100
      : 0x40;
    const PAGE = RomProcessingConstants.PAGE_SIZE;
    const reserved = this.placeChains([], maxPages, true);
    const chainEnd = reserved.reduce((m, r) => Math.max(m, r[1]), 0);
    for (page = 0; page < maxPages; page++) {
      if (this.unmatchedFiles.length === 0) break;
      const pageStart = page << 15; // 0x8000 per page
      // a chain starts at a page start: the page is packed after it, up to the next one
      let start = pageStart;
      for (const [a, b] of reserved) if (a <= start && start < b) start = b;
      const end = reserved.filter(([a]) => a >= start && a < pageStart + PAGE).reduce((m, [a]) => Math.min(m, a), pageStart + PAGE);
      let remain = end - start;
      if (remain <= 0) continue;

      if ((page === 0 && this.config.memoryMode === MemoryMapMode.Lo) ||
          (page === 1 && this.config.memoryMode === MemoryMapMode.Hi)) {
        remain -= RomProcessingConstants.SNES_HEADER_SIZE;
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

    return Math.max(page, Math.ceil(chainEnd / PAGE));
  }

  /**
   * Places each chain (files.json `chain`) as one run, before any other file. Pinned (`free` false): at its original
   * location. Otherwise at the start of the first page where the whole run is free, from the page it was in upward, then
   * downward; in HiROM only pages of the half it keeps to (its first file's `upper`, else the half it was in).
   * Adds the ranges taken to `reserved` and returns it.
   */
  private placeChains(reserved: [number, number][], maxPages: number, free: boolean): [number, number][] {
    const PAGE = RomProcessingConstants.PAGE_SIZE;
    const hi = this.config.memoryMode !== MemoryMapMode.Lo;
    const fits = (ranges: [number, number][]) => ranges.every(([s, e]) => e <= maxPages * PAGE && !reserved.some(([a, b]) => s < b && e > a));
    const hex = (n: number) => n.toString(16).toUpperCase().padStart(6, '0');
    for (const [name, files] of this.chains) {
      const original = files[0].originalLocation ?? 0;
      let ranges: [number, number][] | undefined;
      if (!free) {
        ranges = this.layChain(files, original);
        if (!fits(ranges)) throw new Error(`Chain ${name}: no room at its original location ${hex(original)}`);
      } else {
        const upper = files[0].upper ?? (original & PAGE) !== 0;
        const own = Math.min(Math.floor(original / PAGE), maxPages - 1);
        const pages = [...Array.from({ length: maxPages - own }, (_, i) => own + i), ...Array.from({ length: own }, (_, i) => own - 1 - i)];
        for (const page of pages) {
          if (hi && ((page & 1) === 1) !== upper) continue;
          const tried = this.layChain(files, page * PAGE);
          if (fits(tried)) { ranges = tried; break; }
        }
        if (!ranges) throw new Error(`Chain ${name}: no room for its ${files.length} files`);
      }
      reserved.push(...ranges);
      reserved.sort((a, b) => a[0] - b[0]);
      console.log(`Chain ${name}: ${files.length} files from ${hex(files[0].location)} to ${hex(ranges[ranges.length - 1][1])}`);
    }
    return reserved;
  }

  /**
   * Lays the files of a chain out back to back from `start` and returns the ranges they take. In HiROM the run keeps to
   * the half of a bank `start` is in: at the end of that half it goes on in the same half of the next bank, and a file
   * across that end is written split.
   */
  private layChain(files: ChunkFile[], start: number): [number, number][] {
    const PAGE = RomProcessingConstants.PAGE_SIZE;
    const hi = this.config.memoryMode !== MemoryMapMode.Lo;
    const upper = (start & PAGE) !== 0;
    const ranges: [number, number][] = [];
    let pos = start;
    for (const file of files) {
      if (hi && pos % PAGE === 0 && ((pos & PAGE) !== 0) !== upper) pos += PAGE;
      file.location = pos;
      const pieces = dataRanges(pos, file.size, hi);
      file.split = hi && pieces.length > 1 ? true : undefined;
      if (!pieces.length) continue;
      ranges.push(...pieces);
      pos = pieces[pieces.length - 1][1];
    }
    return ranges;
  }

  /**
   * config.pinnedLayout (opt-in): a file or block whose size is unchanged keeps its original location
   * (files.json start, or a block's first part); a file may span a 32 KB page boundary there only when
   * files.json marks it crossPage. Everything else is packed, page by page, into the space left between
   * the pinned ranges, with the same search as organize().
   * Chains go first.
   *
   * `free` (no pinnedLayout, a project with crossPage files or split files larger than a page): nothing keeps its
   * original location. A crossPage file is packed like any other: one that fits in a page goes into a page, a larger
   * one (HiROM) is placed whole inside one bank first, since a DMA source or a bank-relative read does not leave its bank.
   * A split file goes into the room left at the end of a page and runs on into the same half of the next bank.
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

    // Chains go first: pinned, at their original location; free, from the page they were in
    this.placeChains(reserved, maxPages, free);

    const pinned = new Set<ChunkFile>();
    const candidates = free ? [] : this.unmatchedFiles
      .filter(f => f.originalLocation !== undefined && f.originalSize === f.size)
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
    const kept = pinned.size;

    // A file larger than a page goes whole into one bank (HiROM: two pages). Banks are tried from its original bank up,
    // then down (the low banks stay for the code that must be in them, and the ROM does not grow). In a bank, a place is
    // taken only if each half keeps room for the assembly bound to that bank and half (blocks reached with a 16-bit
    // address); the first such place counting from the bank start, then from the bank end.
    const BANK = 2 * PAGE;
    const banks = Math.floor(maxPages * PAGE / BANK);
    const need = new Map<string, number>();
    for (const f of this.unmatchedFiles) {
      if (pinned.has(f) || !f.parts || f.bank === undefined) continue;
      const upper = f.upper ?? (f.type.isPatch || f.type.isBlock ? true : false);
      const key = `${f.bank}:${upper ? 1 : 0}`;
      need.set(key, (need.get(key) ?? 0) + (f.size || 0));
    }
    const freeIn = (start: number, end: number, taken: [number, number][]) => {
      let free = end - start;
      for (const [a, b] of taken) free -= Math.max(0, Math.min(b, end) - Math.max(a, start));
      return free;
    };
    const large = this.unmatchedFiles.filter(f => !pinned.has(f) && !f.split && f.size > PAGE).sort((a, b) => b.size - a.size);
    for (const f of large) {
      if (this.config.memoryMode === MemoryMapMode.Lo || f.size > BANK) throw new Error(`${f.name} (${f.size} bytes) is larger than a page and cannot be placed`);
      const own = f.originalLocation !== undefined ? Math.min(Math.floor(f.originalLocation / BANK), banks - 1) : 0;
      const order = [...Array.from({ length: banks - own }, (_, i) => own + i), ...Array.from({ length: own }, (_, i) => own - 1 - i)];
      let at = -1;
      for (const bank of order) {
        const bankStart = bank * BANK, bankEnd = bankStart + BANK;
        const inBank = reserved.filter(([a, b]) => a < bankEnd && b > bankStart);
        const starts = [bankStart, ...inBank.map(([, b]) => b), bankEnd - f.size, ...inBank.map(([a]) => a - f.size)]
          .filter(s => s >= bankStart && s + f.size <= bankEnd);
        at = starts.find(s => {
          if (inBank.some(([a, b]) => s < b && s + f.size > a)) return false;
          const taken: [number, number][] = [...inBank, [s, s + f.size]];
          return freeIn(bankStart, bankStart + PAGE, taken) >= (need.get(`${bank}:0`) ?? 0)
            && freeIn(bankStart + PAGE, bankEnd, taken) >= (need.get(`${bank}:1`) ?? 0);
        }) ?? -1;
        if (at >= 0) break;
      }
      if (at < 0) throw new Error(`No bank has room for ${f.name} (${f.size} bytes)`);
      f.location = at;
      pinned.add(f);
      reserved.push([at, at + f.size]);
      console.log(`  ${at.toString(16).toUpperCase().padStart(6, '0')}: ${f.name} (larger than a page, whole in its bank)`);
    }

    reserved.sort((a, b) => a[0] - b[0]);
    const maxEnd = reserved.reduce((m, r) => Math.max(m, r[1]), 0);
    const rest = this.unmatchedFiles.filter(f => !pinned.has(f));
    this.unmatchedFiles.splice(0, this.unmatchedFiles.length, ...rest);
    console.log(`Pinned layout: ${kept} files at their original location, ${rest.length} to place`);
    if (displaced.length) console.log(`  moved, their place is taken: ${displaced.join(', ')}`);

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

        // The room left at the end of a page goes to a split file that is too large for it: it runs on in the same half
        // of the next bank, as the loader reads it.
        // It starts at an even address: a loader that reads words (Brain Lord) would read the last byte of a half and
        // the first of the next bank together.
        const at = position + (position & 1);
        if (free && gapEnd === pageEnd && at < gapEnd && this.config.memoryMode !== MemoryMapMode.Lo) {
          const room = gapEnd - at;
          const index = this.unmatchedFiles.findIndex(f => f.split && f.size > room && (f.upper ?? this.currentUpper) === this.currentUpper
            && dataRanges(at, f.size, true).every(([s, e]) => e <= maxPages * PAGE && !reserved.some(([a, b]) => s < b && e > a)));
          if (index >= 0) {
            const [file] = this.unmatchedFiles.splice(index, 1);
            file.location = at;
            reserved.push(...dataRanges(at, file.size, true));
            reserved.sort((a, b) => a[0] - b[0]);
            console.log(`  ${at.toString(16).toUpperCase().padStart(6, '0')}: ${file.name} (split, runs on into the next bank)`);
          }
        }
      }
    }

    if (this.unmatchedFiles.length > 0) {
      const names = this.unmatchedFiles.map(x => x.name).join('\r\n');
      throw new Error(`Unable to match ${this.unmatchedFiles.length} files\r\n${names}`);
    }

    return Math.max(page, Math.ceil(maxEnd / PAGE));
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



