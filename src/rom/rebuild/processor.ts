import { BinType } from '../../types/resources';
import { ChunkFileUtils, type ChunkFile } from '../../types/files';
import { RomLayout } from './layout';
import { RomWriter } from './writer';
import { Assembler, RomProcessingConstants } from '../..';
import { DbRoot } from '../../database';
import { resolveCompression } from '../../compression';
import { AsmBlock } from '../../types/assembly';
import type { TypedNumber } from '../../types/operands';
import type { ICompressionProvider } from '../../types/compression';
import { MemoryMapMode } from '../../types/addressing';

/** Per part, the changes of its size that patches have made, in offsets of the part as it was before them */
type ResizedParts = Map<AsmBlock, { offset: number; removed: number; added: number }[]>;

/**
 * ROM rebuild processor
 * Converted from ext/GaiaLib/Rom/Rebuild/RomProcessor.cs
 */
export class RomProcessor {
  private readonly writer: RomWriter;

  constructor(writer: RomWriter) {
    this.writer = writer;
  }

  public async repack(allFiles: ChunkFile[], modules?: string[]): Promise<Record<string, AsmBlock>> {
    // Discover files
    //const allFiles = await this.discoverFiles(this.writer._projectRoot.baseDir);

    const patches : ChunkFile[] = [];
    const asmFiles : ChunkFile[] = [];
    const freed: { patch: string; name: string }[] = [];
    const defaultCompression = this.writer.root.compression;
    const conditionFiles = allFiles.map(file => file.name);

    if(modules) conditionFiles.push(...modules);
    
    for (const file of allFiles) {
      if (file.type.isPatch) { patches.push(file); asmFiles.push(file);} 
      else if (file.type.isBlock) asmFiles.push(file);
      else if (!file.struct) continue;
      
      const assembler = new Assembler(this.writer.root, file, conditionFiles);
      const { blocks, includes, reqBank } = assembler.parseAssembly();
      file.parts = blocks;
      file.includes = includes;
      file.bank = reqBank ?? void 0;
      for (const name of assembler.freedFiles) freed.push({ patch: file.name, name });

      if(file.struct) {
        file.includeLookup = {};
        for (const b of file.parts) {
          if(b.label) file.includeLookup[b.label.toUpperCase()] = b;
        }
        file.rawData = undefined;
        file.rawData = new Uint8Array(ChunkFileUtils.calculateSize(file));
        RomWriter.parseAssembly(this.writer.root, file.parts, {}, file.includeLookup!, file.rawData!, file.base);
      }
    }

    for(const file of allFiles) {
      const compression = file.compressed === true ? resolveCompression(file.compression, defaultCompression) : undefined;
      if(compression) {
        if(this.writer.root.config.uncompress && !compression.alwaysPacked){
          file.compressed = false;
        } else if (this.writer.root.config.keepPacked && file.packedData && RomProcessor.packedMatches(file.packedData, file.rawData!, file.type.header ?? 0, compression)) {
          // unchanged since extraction: the original bytes, not those of our packer
          file.rawData = file.packedData;
          file.size = file.packedData.length;
        } else {
          let newData = compression.compact(file.rawData!, file.type.header);
          if(file.type.header) newData = new Uint8Array([...file.rawData!.slice(0, file.type.header), ...newData]);
          file.rawData = newData;
          file.size = newData.length;
        }
      }
    }

    // const patches = allFiles.filter(x => x.type.type === 'Patch');
    // const asmFiles = allFiles.filter(x => !!x.parts);

    // //Assemble code that hasn't been assembled yet
    // for(const asm of asmFiles) {
    //   if(!asm.parts) {
    //     const assembler = new Assembler(this.writer.root, asm.textData!);
    //     const { blocks, includes, reqBank } = assembler.parseAssembly();
    //     asm.parts = blocks;
    //     asm.includes = includes;
    //     asm.bank = reqBank ?? undefined;
    //   }
    // }

    // Assembly processing now happens in project.ts via ChunkBlockReader.analyzeAndResolveChunks()
    // This provides comprehensive cross-referencing and object graph generation

    const masterLookup: Record<string, AsmBlock> = {};

    // Build include lookup map per asm file
    for (const f of asmFiles) {
      f.includeLookup = masterLookup;

      //Add labels from current file
      for (const b of f.parts!) {
        let label = b.label;
        if (label) {
          const override = f.type.isPatch ? RomProcessingConstants.parseOverride(label) : null;
          const isOverride = !!override;
          if(override) label = override.name;

          label = label.toUpperCase();
          if (masterLookup[label]) {
            if (!isOverride) throw new Error(`Duplicate label in ${f.name}: ${label}`);
          } else if (isOverride) {
            //This will be handled by the patch processor
            //throw new Error(`Label not found to override in ${f.name}: ${label}`);
          } else {
            masterLookup[label] = b;
          }
        }
      }
    }

    // Apply patches to asm blocks
    RomProcessor.applyPatches(asmFiles, patches, masterLookup);

    RomProcessor.freeBanks(asmFiles, freed);

    // Calculate ASM sizes
    for (const file of allFiles) ChunkFileUtils.calculateSize(file);
    if (this.writer.root.config.pinnedLayout) RomProcessor.splitRuns(allFiles, asmFiles, this.writer.root.config.memoryMode === MemoryMapMode.Lo);

    // Assign locations
    const layout = new RomLayout(allFiles, this.writer.root);
    const pages = layout.organize();

    // Rebase assemblies
    for (const file of asmFiles) ChunkFileUtils.rebase(file);

    // Create block lookup for resolving labels to locations
    const fileLookup: Record<string, number> = {};
    const fileSizes: Record<string, number> = {};
    for (const f of allFiles) {
      fileLookup[f.name.toUpperCase()] = f.location;
      fileSizes[f.name.toUpperCase()] = f.size;
    }
    
    //Allocate memory for the ROM
    this.writer.allocate(pages);

    // Write all files
    for (const file of allFiles) await this.writer.writeFile(file, fileLookup, fileSizes);
    this.writer.crossBank.throwIfAny();

    return masterLookup;
  }

  /**
   * pinnedLayout: a block whose parts came from separate places in the original ROM (originalRuns) becomes one piece
   * per run of adjacent parts, so that each run can keep its original location. The first piece keeps the block's
   * name, the others are named `<block>@<original location>`. A block whose runs cannot be found again by the label of
   * their first part (renamed or removed) stays whole and is placed as one file.
   */
  public static splitRuns(allFiles: ChunkFile[], asmFiles: ChunkFile[], loRom: boolean): void {
    for (const file of [...asmFiles]) {
      const runs = file.originalRuns;
      const parts = file.parts;
      if (!runs || runs.length < 2 || !parts || file.type.isPatch) continue;

      const cuts = [0];
      for (const run of runs.slice(1)) {
        const label = run.label?.toUpperCase();
        const from = cuts[cuts.length - 1];
        const ix = label ? parts.findIndex((p, i) => i > from && p.label?.toUpperCase() === label) : -1;
        if (ix < 0) break;
        cuts.push(ix);
      }
      if (cuts.length !== runs.length) continue;
      cuts.push(parts.length);

      for (let k = 0; k < runs.length; k++) {
        const piece: ChunkFile = k === 0 ? file : Object.assign(Object.create(Object.getPrototypeOf(file)), file);
        const { start, end } = runs[k];
        piece.parts = parts.slice(cuts[k], cuts[k + 1]);
        for (const part of piece.parts) part.file = piece;
        if (k > 0) piece.name = `${file.name}@${start.toString(16).toUpperCase().padStart(6, '0')}`;
        piece.location = piece.originalLocation = start;
        piece.originalSize = end - start;
        piece.originalRuns = undefined;
        piece.upper = loRom || (start & 0x8000) !== 0;
        ChunkFileUtils.calculateSize(piece);
        if (k > 0) {
          allFiles.push(piece);
          asmFiles.push(piece);
        }
      }
    }
  }

  /** Whether the packed file (header, then packed data) still expands to the unpacked data, header included */
  public static packedMatches(packed: Uint8Array, unpacked: Uint8Array, header: number, compression: ICompressionProvider): boolean {
    if (header < 0) header = 0;
    if (packed.length < header || unpacked.length < header) return false;
    for (let i = 0; i < header; i++) if (packed[i] !== unpacked[i]) return false;
    let expanded: Uint8Array;
    try {
      expanded = compression.expand(packed, header, packed.length - header);
    } catch {
      return false;
    }
    if (expanded.length !== unpacked.length - header) return false;
    for (let i = 0; i < expanded.length; i++) if (expanded[i] !== unpacked[header + i]) return false;
    return true;
  }

  /** `?NOBANK 'file'` in a patch: the layout may put that file in any bank. */
  public static freeBanks(asmFiles: ChunkFile[], freed: { patch: string; name: string }[]): void {
    for (const { patch, name } of freed) {
      const file = asmFiles.find(f => !f.type.isPatch && f.name.toUpperCase() === name.toUpperCase());
      if (!file) throw new Error(`Patch ${patch}: ?NOBANK names a file that does not exist: '${name}'`);
      if (file.bank === undefined) continue;
      file.freedBank = file.bank;
      file.bank = undefined;
      file.freedBy = patch;
    }
  }

  public static applyPatches(asmFiles: ChunkFile[], patches: ChunkFile[], masterLookup: Record<string, AsmBlock>): void {
    const resized: ResizedParts = new Map();
    for (const patch of patches) {
      if(!patch.parts) continue;


      //Separate top level code from the rest of the patch
      let topIx = 0;
      while (topIx < patch.parts.length) {
        if(RomProcessingConstants.parseOverride(patch.parts[topIx].label)) break;
        topIx++;
      }

      const rewriteParts = patch.parts.slice(topIx);
      patch.parts = patch.parts.slice(0, topIx);
      
      let file = patch;
      let dstIx = -1;

      //Process rewrite parts in their own list/loop
      for (const newPart of rewriteParts) {
        const override = RomProcessingConstants.parseOverride(newPart.label);

        //Handle rewrite commands
        if (override) {
          const label = override.name.toUpperCase();
          const match = masterLookup[label];
          if(!match) throw new Error(`Patch ${patch.name} contains a rewrite that does not exist: ${label}`);

          file = match.file!;
          dstIx = file.parts!.indexOf(match);

          switch (override.kind) {
            case 'bytes':
              RomProcessor.replaceBytes(patch, match, newPart, override.offset, override.length, resized);
              dstIx++;
              continue;
            case 'replace':
              masterLookup[label] = newPart;
              file.parts![dstIx++] = newPart;
              newPart.file = file;
              newPart.label = override.name;
              continue;
            case 'head':
            case 'tail':
              //Content is merged into the target block; the replacement part is consumed.
              //Chained inserts that follow land before (head) or after (tail) the target block.
              RomProcessor.checkOpenList(patch, match, newPart, override.kind === 'tail');
              RomProcessor.insertAtEnd(match, newPart, override.kind === 'tail');
              if (override.kind === 'head') RomProcessor.recordResize(resized, match, 0, 0, newPart.size);
              if (override.kind === 'tail') dstIx++;
              continue;
            case 'after':
            case 'before':
              //Pure insert: falls through to the splice below as a separate part
              if (match.objList[match.objList.length - 1]?.isDelimiter) {
                console.warn(
                  `Patch ${patch.name}: '${newPart.label}' is spliced ${override.kind} '${match.label}', which ends with a delimiter. ` +
                  `Use '${override.name}${override.kind === 'after' ? '+=' : '-='}' (or '.${override.kind === 'after' ? 'append' : 'prepend'}') to merge into the list instead.`
                );
              }
              if (override.kind === 'after') dstIx++;
              break;
          }
        }

        file.parts!.splice(dstIx++, 0, newPart);
        newPart.file = file;
      }
    }
  }

  /**
   * Guards a head/tail merge into a list closed with `]!`, which has no delimiter of its own: it either runs on into
   * the next label (a shared tail) or spells its delimiter as a value (an empty list). A delimiter brought in by the
   * replacement would end up at the end of the target and cut the shared tail off, so that is an error. Entries
   * without one are merged; on the tail they land before the shared tail (or after a spelled delimiter), which is
   * worth a warning unless the replacement is itself closed with `]!`.
   */
  private static checkOpenList(patch: ChunkFile, target: AsmBlock, replacement: AsmBlock, atTail: boolean): void {
    if (!target.openList) return;
    const where = `Patch ${patch.name}: '${replacement.label}' merges into '${target.label}', which is closed with ']!' (no delimiter of its own)`;
    if (replacement.objList[replacement.objList.length - 1]?.isDelimiter) {
      throw new Error(
        `${where}. The delimiter of the merged list would end it early and cut off any list it runs on into. ` +
        `Close the merged list with ']!', or replace the whole list with '${target.label}!'.`
      );
    }
    if (atTail && !replacement.openList) {
      console.warn(
        `${where}: the entries land at the end of that label, before the list that follows it, or after the delimiter ` +
        `if the list spells one. Close the merged list with ']!' if this is intended.`
      );
    }
  }

  /**
   * Applies a head (`Label-=` / `Label.prepend`) or tail (`Label+=` / `Label.append`) override.
   *
   * The replacement's objects are merged into the start or end of the target block, which stays
   * in place. A trailing delimiter (array/struct terminator) is never left in the middle of the
   * target: it is detached from both blocks and, if either had one, a single delimiter is
   * re-attached at the end of the target.
   *
   * - Tail: the replacement's delimiter wins over the target's.
   * - Head: the target's delimiter wins over the replacement's.
   *
   * The target size is adjusted by the bytes actually added/removed.
   */
  private static insertAtEnd(target: AsmBlock, replacement: AsmBlock, atTail: boolean): void {
    const targetDelimiter = RomProcessor.detachDelimiter(target);
    const replacementDelimiter = RomProcessor.detachDelimiter(replacement);

    if (atTail) target.objList.push(...replacement.objList);
    else target.objList.unshift(...replacement.objList);
    target.size += replacement.size;

    const delimiter = atTail
      ? replacementDelimiter ?? targetDelimiter
      : targetDelimiter ?? replacementDelimiter;

    if (delimiter) {
      target.objList.push(delimiter);
      target.size += delimiter.size;
    }
  }

  /**
   * Removes and returns the block's trailing delimiter (if any), deducting its size from the block.
   */
  private static detachDelimiter(block: AsmBlock): TypedNumber | undefined {
    const last = block.objList[block.objList.length - 1];
    if (!last?.isDelimiter) return undefined;

    block.objList.pop();
    block.size -= last.size;
    return last;
  }

  /**
   * Applies a `Label#offset` / `Label#offset/length` / `Label.at(offset/length)` byte-replacement override.
   *
   * Without a length, the replacement's content overwrites `replacement.size` bytes of the target block, starting
   * `offset` bytes into it. Target data is stored as discrete objects (instructions, words, strings, pointers...),
   * so any object that is only partially covered by the range is swallowed whole by the replacement. Consequently the
   * target block's size changes by (replacement size - bytes actually removed) whenever the range does not fall on
   * object boundaries.
   *
   * With a length, exactly that many bytes are replaced, whatever the size of the new content: 0 inserts, and an
   * empty block deletes. The range must then start and end between two objects.
   *
   * The offset is that of the part as it was before any patch: `resized` holds the earlier changes of its size.
   */
  private static replaceBytes(patch: ChunkFile, target: AsmBlock, replacement: AsmBlock, offset: number, length: number | undefined, resized: ResizedParts): void {
    const where = `Patch ${patch.name} byte replacement '${replacement.label}'`;
    const exact = length !== undefined;
    const count = length ?? replacement.size;
    if (!exact && count <= 0) throw new Error(`${where} has no content`);

    let start = offset;
    for (const edit of resized.get(target) ?? []) {
      if (offset >= edit.offset + edit.removed) start += edit.added - edit.removed;
      else if (offset + count > edit.offset) throw new Error(`${where} overlaps bytes that an earlier patch replaced with content of another size`);
    }
    const end = start + count;
    if (end > target.size) {
      throw new Error(
        `${where} covers 0x${start.toString(16).toUpperCase()}-0x${(end - 1).toString(16).toUpperCase()} ` +
        `but target block is only 0x${target.size.toString(16).toUpperCase()} bytes`
      );
    }

    // Find the contiguous run of sized objects overlapping [start, end)
    let pos = 0;
    let first = -1;
    let last = -1;
    let removed = 0;
    let from = start;
    for (let i = 0; i < target.objList.length && pos < end; i++) {
      const size = RomProcessingConstants.getSize(target.objList[i]);
      if (size > 0 && pos + size > start) {
        if (first < 0) {
          first = i;
          from = pos;
        }
        last = i;
        removed += size;
      }
      pos += size;
    }

    if (exact && (count > 0 ? from !== start || removed !== count : pos !== start)) {
      throw new Error(`${where} does not start and end between two instructions or values`);
    }
    if (count === 0) {
      // Insert before the object that starts here, or at the end of the part
      pos = 0;
      for (first = 0; first < target.objList.length && pos < start; first++) pos += RomProcessingConstants.getSize(target.objList[first]);
      last = first - 1;
    } else if (first < 0) {
      throw new Error(`${where} does not overlap any data in the target block`);
    }

    target.objList.splice(first, last - first + 1, ...replacement.objList);
    target.size += replacement.size - removed;
    RomProcessor.recordResize(resized, target, offset - (start - from), removed, replacement.size);
  }

  /** Remembers a change of a part's size, so that later `Label#offset` overrides can still use the original offsets */
  private static recordResize(resized: ResizedParts, target: AsmBlock, offset: number, removed: number, added: number): void {
    if (removed === added) return;
    const edits = resized.get(target) ?? [];
    edits.push({ offset, removed, added });
    resized.set(target, edits);
  }
}
