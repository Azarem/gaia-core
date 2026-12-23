import { Registers } from '../../assembly';
import { Op } from '../../types/assembly';
import { RomDataReader } from './reader';
import { ProcessorStateManager } from './processor';
import { ReferenceManager } from './references';
import { StringReader } from './strings';
import { AsmReader } from './asm';
import { TypeParser } from './parser';
import { 
  Address, 
  LocationWrapper, 
  StructDef, 
  BlockReaderConstants,
  RomProcessingConstants,
  TableEntry,
  BinType,
  AsmBlock,
  StatusFlags,
  getListDelimiter,
  DirectByte,
  FieldAddress,
  Word,
  Byte,
} from '../../types';
import type { StringWrapper } from '../../types';

/** Constants known in A, X and Y, the width in bytes of A (M) and of X/Y (XW), and the offset of X/Y from the base of a slot (XD, YD) */
interface DirectRegs { A?: number; X?: number; Y?: number; M?: number; XW?: number; XD?: number; YD?: number }
/** A push: the value when known, its size in bytes (undefined: not known), and the slot offset of a pushed X or Y */
interface DirectStackEntry { value?: number; size?: number; slot?: number }
interface DirectState { direct?: number; regs: DirectRegs; stack: DirectStackEntry[] }
import type { DbRoot } from '../../database';
import { ChunkFile, ChunkFileUtils } from '../../types/files';
import { indexOfAny } from '../../utils';
import { TransformProcessor } from './transforms';

/**
 * Central class for reading and analyzing ROM blocks
 * Converted from GaiaLib/Rom/Extraction/BlockReader.cs
 */
export class BlockReader {
  // Constants
  private static readonly REF_SEARCH_MAX_RANGE = 0x1A0;
  private static readonly BANK_MASK_CHECK = 0x40;
  private static readonly BYTE_DELIMITER_THRESHOLD = 0x100;
  private static readonly BANK_HIGH_MEMORY_1 = 0x7E;
  private static readonly BANK_HIGH_MEMORY_2 = 0x7F;
  private static readonly POINTER_CHARACTERS = ['&', '@'];

  // Location regex pattern: _([A-Fa-f0-9]{6})
  private static readonly LOCATION_REGEX = /_([A-Fa-f0-9]{6})/;

  // Core Dependencies
  public readonly _root: DbRoot;
  public readonly _stringReader: StringReader;
  public readonly _asmReader: AsmReader;
  public _typeParser: TypeParser;
  public _romDataReader: RomDataReader;
  public readonly _stateManager: ProcessorStateManager;
  public _referenceManager: ReferenceManager;
  public _transformProcessor: TransformProcessor;

  // Current Processing State (Database)
  //public _currentBlock!: DbBlock;
  //public _currentPart: DbPart | null = null;
  public _partEnd: number = 0;
  /** D register in the routine being read; undefined: not known, or direct page names are off for the part */
  public _direct?: number;
  /** What the routine pushed: the value when known, and its size in bytes (undefined: not known) */
  private _directStack: DirectStackEntry[] = [];
  /** State carried by forward branches to their target (file offset) */
  private _directPending = new Map<number, DirectState>();
  /** The instruction before ended the flow (BRA, JMP, RTS...): only branches reach the next one */
  private _directFlowEnds = false;
  /** What `trackDirect` knows of A, X and Y (see DirectRegs) */
  private _regs: DirectRegs = {};
  
  // ChunkFile Processing State
  public _currentChunk: ChunkFile | null = null;
  public _currentAsmBlock: AsmBlock | null = null;
  /** Where the routine that trackDirect follows starts: a branch back before it is no loop */
  private _directStart = 0;
  /** The registers each instruction of the routine was read with: a branch back (a loop) keeps what its turns leave the same */
  private _directSeen = new Map<number, DirectRegs>();
  /** Jump targets made labels inside their routine (AddressingModeHandler.markInsideJump); re-read if they turn out to be routines */
  public _insideJumps = new Set<number>();
  public _enrichedChunks: ChunkFile[] = [];

  constructor(romData: Uint8Array, root: DbRoot) {
    this._root = root;
    this._romDataReader = new RomDataReader(romData);
    this._stateManager = new ProcessorStateManager();
    this._referenceManager = new ReferenceManager(root);
    this._transformProcessor = new TransformProcessor(this);

    this._stringReader = new StringReader(this as any);
    this._asmReader = new AsmReader(this as any);
    this._typeParser = new TypeParser(this as any);
  }

  /**
   * Processes predefined overrides for registers and bank notes
   */
  private initializeOverrides(): void {
    for (const [location, overrides] of Object.entries(this._root.overrides)) {
      for (const [register, value] of Object.entries(overrides)) {
        switch (register) {
          case 'M':
            this._stateManager.get('statusFlags').setFlag(parseInt(location), StatusFlags.AccumulatorMode, value === 1);
            break;
          case 'X':
            this._stateManager.get('statusFlags').setFlag(parseInt(location), StatusFlags.IndexMode, value === 1);
            break;
          case 'B':
            this._stateManager.get('dataBank').set(parseInt(location), value);
            break;
          case 'type':
            this._referenceManager.tryAddStruct(parseInt(location), value);
            break;
          case 'name':
            this._referenceManager.tryAddName(parseInt(location), value);
            break;
        }
      }
    }
    for (const [location, value] of Object.entries(this._root.names)) {
      this._referenceManager.tryAddName(parseInt(location), value);
    }
    for (const [location, value] of Object.entries(this._root.types)) {
      this._referenceManager.tryAddStruct(parseInt(location), value);
    }
  }

  /**
   * Processes predefined file references
   */
  // private initializeFileReferences(): void {
  //   for (const file of this._root.files) {
  //     this._referenceManager.tryAddName(file.start, file.name);
  //   }
  // }

  /**
   * Resolves mnemonic for a given address
   */
  public resolveMnemonic(addr: Address, emitAll: boolean): void {
    let offset = 0;
    const isWram = addr.bank === 0x7E || addr.bank === 0x7F;

    if (isWram) {
      if (!addr.isShort && !emitAll) return;
      offset = addr.toInt();
    }
    else if (!addr.isCodeBank || addr.offset >= 0x8000) return;
    // A long address into the low area of a code bank other than $00/$80 (e.g. LDA $1E0000,X) is a table base reached with
    // a large index, not the RAM/register the name stands for; its define would also clash with the $00 one
    else if (!addr.isShort && (addr.bank & 0x7F) !== 0) return;
    else if (addr.isShort && !emitAll) return;
    else offset = addr.offset;
    
    let label = this._root.mnemonics[offset];
    if (!label) return;

    const ix = indexOfAny(label, RomProcessingConstants.OPERATORS);
    if (ix >= 0) {
      let opnd = parseInt(label.substring(ix + 1), 16);
      if(label[ix] === '-')
        opnd = -opnd;
      
      offset -= opnd;

      label = label.substring(0, ix);
    }

    if (isWram && addr.isShort) {
      this._currentChunk!.mnemonics[`S_${label}`] = (offset & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
      return;
    }

    if (!isWram && !addr.isShort) {
      this._currentChunk!.mnemonics[`L_${label}`] = (addr.bank << 16 | offset).toString(16).toUpperCase().padStart(6, '0');
      return;
    }

    this._currentChunk!.mnemonics[label] = offset.toString(16).toUpperCase().padStart(offset <= 0xFFFF ? 4 : 6, '0');
  }

  /**
   * Resolves name for a location (delegated to ReferenceManager)
   */
  // public resolveName(location: number, type: AddressType, isBranch: boolean): string {
  //   return this._referenceManager.resolveName(location, type, isBranch);
  // }

  /**
   * Resolves include for a location
   */
  public resolveInclude(loc: number, isBranch: boolean): void {
    const rewrite = this._currentChunk?.compressed ? undefined : this._root.rewrites[loc];
    const adjLoc = rewrite ?? loc;

    const [outside, foundBlock, foundPart] = ChunkFileUtils.isOutsideWithPart(this._enrichedChunks, this._currentChunk!, adjLoc);
    
    if (foundPart && rewrite) {
      const name = BlockReaderConstants.POINTER_CHARACTERS.includes(foundPart.structName![0]) ? foundPart.structName!.substring(1) : foundPart.structName!;
      if (this._root.stringTypes[name]) {
        this._referenceManager.markerTable.set(loc, loc - rewrite);
        this._referenceManager.markerTable.set(rewrite, loc - rewrite);
      }
    }

    if (outside && foundBlock && foundPart) {
      //if(foundBlock.location === loc) return; //Defer to direct file references
      //if(foundBlock.parts?.length === 1 && foundBlock.location === loc) return;
      this._currentAsmBlock!.includes!.add({block: foundBlock, part: foundPart});
    } else if (isBranch && !this._referenceManager.tryGetName(adjLoc).found) {
      // Not found in the name table (checked above), so this is a plain registration of `{prefix}loc_{adjLoc}`
      this._referenceManager.createBranchLabel(adjLoc);
    }
  }

  /**
   * Notes a type at a location and manages chunk references
   */
  public noteType(loc: number, type: string, silent: boolean = false, reg?: Registers): string {
    const typeName = RomProcessingConstants.stripMarkers(type);
    //const isSoft = type[0] === '~';
    //const isRaw = type[type.length - 1] === '!';
    if(!this._referenceManager.tryAddStruct(loc, type) && typeName.name === 'Branch') return this._referenceManager.tryGetName(loc).referenceName ?? '';
    //if(!oldStruct || oldStruct === 'Branch') this._referenceManager.structTable.set(loc, type);

    const nameResult = this._referenceManager.tryGetName(loc);
    let name: string;
    
    if (!nameResult.found || nameResult.isSoft) {
      name = this._referenceManager.createTypeName(type, loc);
      this._referenceManager.tryAddName(loc, `${typeName.isSoft ? "~" : ""}${name}`);
    } else {
      name = nameResult.referenceName!;
    }

    if (!silent && type === BlockReaderConstants.CODE_TYPE && reg) {
      this.updateRegisterState(loc, reg);
    }

    return name;
  }

  public updateRegisterState(loc: number, reg: Registers): void {
    for (const [key, value] of Object.entries(reg.value)) {
      if (value === undefined || value === null) continue;
      this._stateManager.get(key).tryAdd(loc, value);
    }
    // if (reg.accumulatorFlag !== undefined) {
    //   this._stateManager.tryAddAccumulatorFlag(loc, reg.accumulatorFlag);
    // }
    // if (reg.indexFlag !== undefined) {
    //   this._stateManager.tryAddIndexFlag(loc, reg.indexFlag);
    // }
    if (reg.stack.location > 0) {
      this._stateManager.tryAddStackPosition(loc, reg.stack.location);
    }
  }

  /**
   * Checks if a delimiter has been reached
   */
  public delimiterReached(delimiter?: number): boolean {
    if (delimiter === undefined) {
      return false;
    }

    if (delimiter >= BlockReaderConstants.BYTE_DELIMITER_THRESHOLD) {
      if (this._romDataReader.peekShort() === delimiter) {
        this._romDataReader.position += 2;
        return true;
      }
    } else if (this._romDataReader.peekByte() === delimiter) {
      this._romDataReader.position++;
      return true;
    }

    return false;
  }

  /**
   * Checks if processing of the current part can continue
   */
  public partCanContinue(): boolean {
    return this._romDataReader.position < this._partEnd && 
           !this._referenceManager.containsStruct(this._romDataReader.position);
  }

  public analyzeAndResolve(): ChunkFile[] {
    console.log('analyzeAndResolve started');
    this.initializeOverrides();
    //this.initializeFileReferences();
    this.createChunkFilesFromDatabase();
    this.initializeBlocksAndParts();
    this.analyzeChunkFiles();
    this.resolveReferences();
    console.log('analyzeAndResolve complete');
    
    return this._enrichedChunks;
  }

  /**
   * Analyzes all blocks in the ROM
   */
  // private analyzeBlocks(): void {
  //   this.initializeBlocksAndParts();

  //   for (const chunk of this._enrichedChunks) {
  //     this._currentChunk = chunk;
  //     for (const part of chunk.parts || []) {
  //       this.processPart(part);
  //     }
  //   }
  // }

  /**
   * Initializes blocks and parts with base references
   */
  private initializeBlocksAndParts(): void {
    console.log('initializeBlocksAndParts');
    for (const block of this._enrichedChunks) {
      this._referenceManager.fileTable.set(block.location, block.name);
      for (const part of block.parts || []) {
        if(part.structName) {
          this._referenceManager.tryAddStruct(part.location, part.structName);
        }
        if(part.label) {
          this._referenceManager.tryAddName(part.location, part.label);
        }
      }
      this._referenceManager.tryAddName(block.location, block.name);
    }
  }

  /**
   * Processes a single part
   */
  public processPart(part: AsmBlock): void {
    this._currentAsmBlock = part;
    this._romDataReader.position = part.location;
    this._partEnd = part.location + part.size;

    let currentStruct = RomProcessingConstants.stripMarkers(part.structName || BlockReaderConstants.CODE_TYPE);

    const chunks: TableEntry[] = [];
    const reg = new Registers(this._root.config.memoryMode); //platform.createRegisters()
    const bank : number | undefined = undefined;
    let last: TableEntry | null = null;

    while (this._romDataReader.position < this._partEnd) {
      this.hydrateRegisters(reg);
  
      const structResult = this._referenceManager.tryGetStruct(this._romDataReader.position);
      if (structResult.found) {
        currentStruct = { raw: structResult.rawType!, name: structResult.chunkType!, isSoft: structResult.isSoft!, isRaw: structResult.isRaw! };
        //current = structResult.isSoft ? "~" + structResult.chunkType! : structResult.chunkType!;
      } else if (last !== null && !this._root.stringTypes[currentStruct.name]) {
        this.processContinuousEntry(currentStruct.raw, reg, bank, last);
        continue;
      }

      if(!this._referenceManager.nameTable.has(this._romDataReader.position)) {
        const name = this._referenceManager.createTypeName(currentStruct.name, this._romDataReader.position);
        this._referenceManager.nameTable.set(this._romDataReader.position, name);
      }
      last = new TableEntry(this._romDataReader.position);
      chunks.push(last);
      this.processNewEntry(currentStruct.raw, reg, bank, last);
    }

    part.objList = chunks;
  }

  /**
   * Processes a continuous entry (same type as previous)
   */
  private processContinuousEntry(current: string, reg: Registers, bank: number | undefined, last: TableEntry): void {
    let obj = this._typeParser.parseType(current, reg, 0, bank, false);
    if (!Array.isArray(last.object)) last.object = [last.object];
    (last.object as unknown[]).push(obj);
  }

  /**
   * Processes a new entry
   */
  private processNewEntry(current: string, reg: Registers, bank: number | undefined, last: TableEntry): void {
    let res = this._typeParser.parseType(current, reg, 0, bank);
    if (current.indexOf("[") !== -1 || (
      BlockReaderConstants.POINTER_CHARACTERS.includes(current[0]) 
      && !Array.isArray(res))
     ) res = [res];
    last.object = res;
  }

  /**
   * Creates ChunkFile objects from database structure
   */
  private createChunkFilesFromDatabase(): void {
    console.log('createChunkFilesFromDatabase');
    // Clear any previous results
    this._enrichedChunks = [];
    this.createChunkFilesFromSfx();
    // Convert DbFiles to binary ChunkFiles with rawData
    this.createChunkFilesFromDbFiles();
    // Convert DbBlocks to assembly ChunkFiles with parts
    this.createChunkFilesFromDbBlocks();
  }

  /**
   * Creates binary ChunkFiles from DbFiles (enriched with rawData)
   */
  private createChunkFilesFromSfx(): void {
    let pos = this._root.config.sfxLocation;
    let offset = 0;
    const count = this._root.config.sfxCount;
    const romData = this._romDataReader.romData;
    const fileType = Object.values(this._root.fileTypes).find(x => x.type === BinType.Sound)!;

    const getByte = this._root.config.sfxType === 'Striped' ? () => {
      const byte = romData[pos + offset++];
      if(offset & RomProcessingConstants.PAGE_SIZE) offset += RomProcessingConstants.PAGE_SIZE;
      return byte;
    } : () => romData[pos + offset++];

    const getSize = () => getByte() | (getByte() << 8);

    const getBytes = this._root.config.sfxType === 'Striped' ? (size: number) => {
      let end = offset + size;
      let data: Uint8Array;
      if (end & RomProcessingConstants.PAGE_SIZE) {
        const endLen = end & 0x7FFF;
        size -= endLen;
        data = romData.slice(pos + offset, pos + offset + size);
        offset += size + RomProcessingConstants.PAGE_SIZE;
        end = offset + endLen;
        const data2 = romData.slice(pos + offset, pos + end);
        data = new Uint8Array([...data, ...data2]);
      } else {
        data = romData.slice(pos + offset, pos + end);
      }
      offset = end;
      return data;
    } : (size: number) => {
      const end = offset + size;
      const data = romData.slice(pos + offset, pos + end);
      offset = end;
      return data;
    }

    for (let i = 0; i < count; i++) {
      const size = getSize();
      const startPos = pos + offset;
      const data = getBytes(size);

      const chunk = new ChunkFile(fileType, `sfx${i.toString(16).toUpperCase().padStart(2, '0')}`, size, startPos);
      chunk.rawData = data;
      chunk.group = 'sfx';
      this._enrichedChunks.push(chunk);
    }
  }

  /**
   * Creates binary ChunkFiles from DbFiles (enriched with rawData)
   */
  private createChunkFilesFromDbFiles(): void {
    for (const dbFile of this._root.files) {
      const fileType = this._root.fileTypes[dbFile.type];
      const chunkFile = new ChunkFile(fileType, dbFile.name);
      chunkFile.enrichWithRawDataFromDbFile(dbFile, this._romDataReader.romData, this._root.compression);
      this._enrichedChunks.push(chunkFile);
    }
  }

  /**
   * Creates assembly ChunkFiles from DbBlocks (enriched with parts)
   */
  private createChunkFilesFromDbBlocks(): void {
    const fileType = Object.values(this._root.fileTypes).find(x => x.isBlock)!;
    for (const block of this._root.blocks) {
      const chunkFile = new ChunkFile(fileType, block.name);
      chunkFile.enrichWithAsmBlocksFromDbBlock(block, this._root.config.memoryMode, this._root.config.directPage);
      this._enrichedChunks.push(chunkFile);
    }
  }
  /**
   * A struct array is read in one pass, so a pointer to one of its records found after the record was read (a record
   * that points at itself or at a later record of the same array, or at its delimiter: an empty tail list) gets no
   * entry and no label. Reads such parts
   * again: a record start that a struct of the same type is now registered at becomes the start of a new entry.
   * Repeats while new references appear (a re-read registers the same pointers again, so it settles quickly).
   */
  private reprocessReferencedRecords(): void {
    const norm = (n: string) => n.replaceAll('-', '_').replaceAll(' ', '_').toLowerCase();

    for (let pass = 0; pass < 8; pass++) {
      const keys = [...this._referenceManager.structTable.keys()].sort((a, b) => a - b);
      const firstAtOrAfter = (loc: number) => {
        let lo = 0, hi = keys.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid] < loc) lo = mid + 1; else hi = mid; }
        return lo;
      };

      let changed = 0;
      for (const chunkFile of this._enrichedChunks) {
        if (!chunkFile.parts?.length || chunkFile.compressed) continue;
        for (const part of chunkFile.parts) {
          const entryStarts = new Set<number>();
          const recordTypes = new Map<number, string>();
          // a string type read before the pointers to its strings were seen: a string referenced from inside one
          const stringTypes = new Set<string>();
          for (const entry of part.objList) {
            if (!(entry instanceof TableEntry)) continue;
            entryStarts.add(entry.location);
            for (const o of Array.isArray(entry.object) ? entry.object : [entry.object]) {
              const s = o as { string?: unknown; type?: { name?: string } };
              if (s && typeof s === 'object' && typeof s.string === 'string' && s.type?.name) stringTypes.add(norm(s.type.name));
            }
            const visit = (o: unknown) => {
              if (Array.isArray(o)) {
                const end = getListDelimiter(o);
                if (end) recordTypes.set(end.location, norm(end.type));
                for (const x of o) visit(x);
                return;
              }
              const def = o as StructDef;
              if (def && typeof def === 'object' && typeof def.location === 'number' && Array.isArray(def.parts) && typeof def.name === 'string') {
                // a subtype picked by a leading discriminator starts at that discriminator: the record's location is
                // after it (the parser hides the value)
                const sub = this._root.structs[norm(def.name)];
                const parent = sub?.parent ? this._root.structs[norm(sub.parent)] : undefined;
                const hidden = parent?.discriminator === 0 && sub!.discriminator !== undefined
                  && (sub!.discriminatorLogic ?? parent.discriminatorLogic ?? '=') === '='
                  ? ((sub!.discriminatorSize ?? parent.discriminatorSize ?? 1) > 1 || sub!.discriminator >= 256 ? 2 : 1) : 0;
                recordTypes.set(def.location - hidden, norm(def.name));
              }
            };
            if (Array.isArray(entry.object)) visit(entry.object);
          }
          const end = part.location + part.size;
          // a jump target read as a label inside its routine that a JSL, a pointer or a handler address read later made a routine
          let routine = false;
          if (this._insideJumps.size) for (let i = firstAtOrAfter(part.location + 1); i < keys.length && keys[i] < end; i++) {
            const loc = keys[i];
            if (!this._insideJumps.has(loc) || entryStarts.has(loc)) continue;
            const registered = this._referenceManager.tryGetStruct(loc);
            if (!registered.isSoft && registered.chunkType !== 'Branch') { routine = true; break; }
          }
          if (!routine && !recordTypes.size && !stringTypes.size) continue;

          let split = routine;
          for (let i = firstAtOrAfter(part.location + 1); i < keys.length && keys[i] < end; i++) {
            if (split) break;
            const loc = keys[i];
            if (entryStarts.has(loc)) continue;
            const registered = this._referenceManager.tryGetStruct(loc);
            if (stringTypes.size && !registered.isSoft && stringTypes.has(norm(registered.chunkType!))) { split = true; break; }
            const recordType = recordTypes.get(loc);
            if (recordType === undefined) continue;
            // a record of a polymorphic list is named by its subtype: a pointer typed with the parent matches it too
            const registeredType = norm(registered.chunkType!);
            const parentType = this._root.structs[recordType]?.parent;
            if (registered.isSoft || (registeredType !== recordType && (parentType === undefined || norm(parentType) !== registeredType))) continue;
            split = true;
            break;
          }
          if (!split) continue;

          this._currentChunk = chunkFile;
          this._romDataReader.offset = chunkFile.base;
          this._currentAsmBlock = part;
          this.processPart(part);
          changed++;
        }
      }
      if (!changed) break;
      console.log(`Re-read ${changed} parts for records referenced from inside their array`);
    }
  }

  /**
   * Analyzes only assembly ChunkFiles (those with parts from DbBlocks)
   */
  private analyzeChunkFiles(): void {
    console.log('analyzeChunkFiles');
    
    for (const chunkFile of this._enrichedChunks) {
      if(!chunkFile.parts?.length) continue;
      chunkFile.referenceManager = this._referenceManager;
      this._currentChunk = chunkFile;
      this._romDataReader.offset = chunkFile.base;
      for (const asmBlock of chunkFile.parts) {
        this._currentAsmBlock = asmBlock;
        this.processPart(asmBlock);
      }
    }

    this.reprocessReferencedRecords();

    const oldState = this._referenceManager;
    const oldReader = this._romDataReader;
    const oldTypeParser = this._typeParser;
    
    for (const chunkFile of this._enrichedChunks) {
      if(!chunkFile.struct || !chunkFile.compressed) continue;
      this._currentChunk = chunkFile;

      const asmBlock = new AsmBlock(chunkFile, 0, chunkFile.size, chunkFile.name, chunkFile.struct);
      chunkFile.parts = [asmBlock];
      this._currentAsmBlock = asmBlock;
      // Locations in this pass are 0-oriented to the file, so generated names would collide across files.
      // Prefix them with the file name; the root part (location 0) keeps the bare file name.
      this._referenceManager = chunkFile.referenceManager = new ReferenceManager(this._root, `${chunkFile.name}_`);
      this._referenceManager.tryAddName(asmBlock.location, chunkFile.name);
      this._romDataReader = new RomDataReader(chunkFile.rawData!, chunkFile.base);
      this._typeParser = new TypeParser(this);
      this.processPart(asmBlock);
    }

    this._referenceManager = oldState;
    this._romDataReader = oldReader;
    this._typeParser = oldTypeParser;
  }

  /**
   * Resolves references in assembly ChunkFiles only
   */
  private resolveReferences(): void {
    console.log('resolveReferences');
    for (const chunkFile of this._enrichedChunks) {
      if(!chunkFile.parts?.length) continue;
      this._currentChunk = chunkFile;
      for (const asmBlock of chunkFile.parts) {
        this._currentAsmBlock = asmBlock;
        this.resolveObject(asmBlock.objList, false);
      }
    }
  }

  /**
   * Resolves a single object and its references
   */
  private resolveObject(obj: unknown, isBranch: boolean): void {
    if(obj === undefined || obj === null) return;

    if (typeof obj === 'string') {
      // String objects don't need resolution
      return;
    }

    if (Array.isArray(obj)) {
      for (const o of obj) {
        this.resolveObject(o, isBranch);
      }
      return;
    }

    if (obj instanceof DirectByte) {
      this.resolveDirect(obj);
      return;
    }

    if (obj instanceof FieldAddress) {
      this.resolveField(obj);
      return;
    }

    if (obj instanceof Address) {
      this.resolveMnemonic(obj, true);
      return;
    }

    if (typeof obj === 'number') {
      this.resolveInclude(obj, isBranch);
      return;
    }

    if (obj instanceof LocationWrapper) {
      this.resolveInclude(obj.location, isBranch);
      return;
    }

    if (obj instanceof TableEntry) {
      this.resolveObject(obj.object, isBranch);
      return;
    }

    if (obj instanceof Op) {
      this.resolveOperationObject(obj);
      return;
    }

    if (typeof obj === 'object') {
      if ('string' in obj && 'type' in obj) {
        // StringWrapper
        this._stringReader.resolveString(obj as StringWrapper, isBranch);
        return;
      }

      if ('name' in obj && 'parts' in obj) {
        // StructDef
        this.resolveObject((obj as StructDef).parts, isBranch);
        return;
      }
    }
  }

  /**
   * Resolves references in an operation object
   */
  private resolveOperationObject(op: Op): void {
    const branch = this.isBranchOperation(op);
    for (const opnd of op.operands) {
      this.resolveObject(opnd, branch);
    }
  }

  /**
   * Checks if an operation is a branch operation
   */
  private isBranchOperation(op: Op): boolean {
    return op.mode === 'PCRelative' ||
           op.mode === 'PCRelativeLong' ||
           op.mnem[0] === 'J';
  }

  /**
   * Starts a routine: D is the value set for the part (config.directPage, or `direct` of the block or part).
   * A, X and Y are not known, X and Y hold the base of a slot (offset 0, see `indexBase`), and the stack is empty.
   */
  public resetDirect(): void {
    this._direct = this._currentAsmBlock?.direct;
    this._directStack = [];
    this._regs = { XD: 0, YD: 0 };
    this._directPending = new Map();
    this._directFlowEnds = false;
    this._directStart = this._romDataReader.position;
    this._directSeen = new Map();
  }

  /** The state that `trackDirect` follows, copied (for a branch target). */
  private directState(): DirectState {
    return { direct: this._direct, regs: { ...this._regs }, stack: this._directStack.map(e => ({ ...e })) };
  }

  /**
   * Called before each instruction is read. Where a forward branch or jump of the routine lands, the state it carried is
   * merged with the state of the instruction before (a value that differs becomes unknown); after `BRA`, `JMP`, `RTS` and the
   * like, only the branches reach the instruction, so their state is taken; with none, the instruction is reached from
   * elsewhere and starts like a routine (D of the part, A, X and Y not known, X and Y at the base of a slot).
   */
  public enterInstruction(position: number): void {
    if (this._currentAsmBlock?.direct === undefined) return;
    const pending = this._directPending.get(position);
    this._directPending.delete(position);
    if (this._directFlowEnds) {
      this._directFlowEnds = false;
      if (pending) { this._direct = pending.direct; this._regs = pending.regs; this._directStack = pending.stack; }
      else {
        // reached from elsewhere (a call or a jump table): it starts like a routine, keeping only the widths
        this._direct = this._currentAsmBlock.direct;
        this._directStack = [];
        this._regs = { M: this._regs.M, XW: this._regs.XW, XD: 0, YD: 0 };
      }
    } else if (pending) this.mergeDirect(pending);
    this._directSeen.set(position, { ...this._regs });
  }

  private mergeDirect(other: DirectState): void {
    if (this._direct !== other.direct) this._direct = undefined;
    const r = this._regs as Record<string, number | undefined>, o = other.regs as Record<string, number | undefined>;
    for (const k of new Set([...Object.keys(r), ...Object.keys(o)])) if (r[k] !== o[k]) r[k] = undefined;
    const same = this._directStack.length === other.stack.length && this._directStack.every((e, i) => JSON.stringify(e) === JSON.stringify(other.stack[i]));
    if (!same) this._directStack = [];
  }

  /**
   * What an indexed operand below `$100` reads through X (or Y): `exact` when the register holds a known constant (the
   * operand is then the address constant + nn), otherwise `slot`: the offset of the register from the base of the slot
   * it was loaded with (`INX`, `INY` move it). Undefined when neither is known (after a loop that moves it).
   */
  public indexBase(byY: boolean): { exact?: number; slot?: number } | undefined {
    const r = this._regs;
    const value = byY ? r.Y : r.X, slot = byY ? r.YD : r.XD;
    if (value !== undefined) return { exact: value };
    if (slot !== undefined) return { slot };
    return undefined;
  }

  /**
   * Follows D through one instruction. A, X and Y keep the 16-bit constants loaded into them (`LDA/LDX/LDY #imm`,
   * the transfers between them, `TDC`), and the stack keeps what is pushed (`PHA`, `PHX`, `PHY`, `PEA`, `PHD`, and the
   * one-byte `PHB`, `PHK`, `PHP`), so `TCD` and `PLD` give D its new value: `LDX #imm`, `PHX`, `PLD` as well as
   * `LDA #imm`, `TCD` or `PHD` ... `PLD`. The width of a push comes from `REP`/`SEP` or from the last immediate load.
   * X and Y also keep their offset from the base of a slot: a load of an unknown value (`LDX $1C`, `TAX` after `ADC`) is
   * taken as the base of a slot (offset 0), `INX`/`DEX` move it, a pull gives back the offset pushed. A branch back (a loop)
   * makes A, X, Y and their offsets unknown, and branches forward carry the state to their target (`enterInstruction`).
   * Anything else that writes a register makes it unknown; a pull that does not match the push makes D unknown.
   * Only for parts with direct page names.
   */
  public trackDirect(mnem: string, mode: string, operands: unknown[]): void {
    if (this._currentAsmBlock?.direct === undefined) return;
    const r = this._regs;
    const imm = mode === 'Immediate' ? operands[0] : undefined;
    const load = (reg: 'A' | 'X' | 'Y', width: 'M' | 'XW') => {
      if (imm instanceof Word) { r[reg] = imm.value; r[width] = 2; }
      else if (imm instanceof Byte) {
        r[width] = 1;
        // an 8-bit load replaces only the low byte; the high byte of A stays (B), X and Y have none
        r[reg] = reg === 'A' && r.A !== undefined ? (r.A & 0xff00) | imm.value : reg === 'A' ? undefined : imm.value;
      } else r[reg] = undefined;
    };
    // X or Y loaded: a constant is exact; an unknown value is the base of a slot; a label (a pointer to a table) is neither
    const loadIndex = (reg: 'X' | 'Y') => {
      load(reg, 'XW');
      const d = reg === 'X' ? 'XD' : 'YD';
      r[d] = r[reg] !== undefined || mode === 'Immediate' ? undefined : 0;
    };
    const copy = (to: 'X' | 'Y', from: 'A' | 'X' | 'Y') => {
      r[to] = r[from];
      const d = to === 'X' ? 'XD' : 'YD';
      r[d] = from === 'A' ? (r.A === undefined ? 0 : undefined) : r[from === 'X' ? 'XD' : 'YD'];
    };
    const step = (reg: 'X' | 'Y', by: number) => {
      const v = r[reg], d = reg === 'X' ? 'XD' : 'YD', dv = r[d];
      r[reg] = v === undefined ? undefined : (v + by) & (r.XW === 1 ? 0xff : 0xffff);
      r[d] = dv === undefined ? undefined : dv + by;
    };
    const push = (value: number | undefined, size: number | undefined, slot?: number) => this._directStack.push({ value, size, slot });
    const pushReg = (reg: 'A' | 'X' | 'Y', width: 'M' | 'XW') => {
      const size = r[width], value = r[reg];
      push(value === undefined ? undefined : size === 1 ? value & 0xff : value, size, reg === 'X' ? r.XD : reg === 'Y' ? r.YD : undefined);
    };
    const pullEntry = (size: number | undefined) => {
      const top = this._directStack.pop();
      // a width not known on one side (no REP/SEP or immediate load yet) still pulls the entry; its value only with the same width
      if (!top || top.size === undefined || size === undefined) return top;
      if (top.size === size) return top;
      this._directStack = [];  // the pushes and pulls no longer line up
      return undefined;
    };
    const pull = (size: number | undefined): number | undefined => {
      const top = pullEntry(size);
      return top && top.size !== undefined && top.size === size ? top.value : undefined;
    };
    const pullIndex = (reg: 'X' | 'Y') => {
      const top = pullEntry(r.XW);
      r[reg] = top && top.size !== undefined && top.size === r.XW ? top.value : undefined;
      r[reg === 'X' ? 'XD' : 'YD'] = top ? top.slot : undefined;
    };
    const target = operands[0] instanceof LocationWrapper ? operands[0].location : undefined;
    const here = this._romDataReader.position;
    switch (mnem) {
      case 'LDA': load('A', 'M'); break;
      case 'LDX': loadIndex('X'); break;
      case 'LDY': loadIndex('Y'); break;
      case 'TAX': copy('X', 'A'); break;
      case 'TAY': copy('Y', 'A'); break;
      case 'TXA': r.A = r.X; break;
      case 'TYA': r.A = r.Y; break;
      case 'TXY': copy('Y', 'X'); break;
      case 'TYX': copy('X', 'Y'); break;
      case 'TDC': r.A = this._direct; break;
      case 'TCD': this._direct = r.A; break;
      case 'REP': case 'SEP':
        if (imm instanceof Byte || imm instanceof Word) {
          const size = mnem === 'REP' ? 2 : 1;
          if (imm.value & 0x20) r.M = size;
          if (imm.value & 0x10) r.XW = size;
        }
        break;
      case 'PHA': pushReg('A', 'M'); break;
      case 'PHX': pushReg('X', 'XW'); break;
      case 'PHY': pushReg('Y', 'XW'); break;
      case 'PEA': push(operands[0] instanceof Address ? operands[0].offset : undefined, 2); break;
      case 'PEI': case 'PER': push(undefined, 2); break;
      case 'PHD': push(this._direct, 2); break;
      case 'PHB': case 'PHK': case 'PHP': push(undefined, 1); break;
      case 'PLD': this._direct = pull(2); break;
      case 'PLA': r.A = pull(r.M); break;
      case 'PLX': pullIndex('X'); break;
      case 'PLY': pullIndex('Y'); break;
      case 'PLB': case 'PLP': pull(1); break;
      case 'INX': step('X', 1); break;
      case 'DEX': step('X', -1); break;
      case 'INY': step('Y', 1); break;
      case 'DEY': step('Y', -1); break;
      case 'TSX': r.X = r.XD = undefined; break;
      case 'ADC': case 'SBC': case 'AND': case 'ORA': case 'EOR': case 'XBA': case 'TSC':
        r.A = undefined; break;
      case 'ASL': case 'LSR': case 'ROL': case 'ROR': case 'INC': case 'DEC':
        if (mode === 'Accumulator') r.A = undefined;
        break;
      case 'MVN': case 'MVP': r.A = r.X = r.Y = r.XD = r.YD = undefined; break;
      case 'JSR': case 'JSL':
        // the routine called may change A and the values in X and Y; it keeps X and Y at the slot they point at (the slot
        // of an object stays in X across its calls), and the stack is balanced when it returns
        // a register whose slot is not known is taken as the base of one, as a load of an unknown value is (a routine
        // such as ObjectSpawn gives back a slot in Y)
        r.A = r.X = r.Y = undefined; r.XD ??= 0; r.YD ??= 0; break;
      case 'BCC': case 'BCS': case 'BEQ': case 'BNE': case 'BMI': case 'BPL': case 'BVC': case 'BVS':
      case 'BRA': case 'BRL': case 'JMP':
        if (target !== undefined && target >= here) {
          // forward: the target starts with this state, merged with any other way in
          const pending = this._directPending.get(target);
          if (pending) { const save = this.directState(); this.mergeDirect(pending); this._directPending.set(target, this.directState()); this._direct = save.direct; this._regs = save.regs; this._directStack = save.stack; }
          else this._directPending.set(target, this.directState());
        } else if (target !== undefined && target >= this._directStart) {
          // back inside the routine: a loop; a register its turns change is not known after it (a branch to code before
          // the routine leaves it)
          const seen = this._directSeen.get(target);
          const rr = r as Record<string, number | undefined>;
          if (seen) { const o = seen as Record<string, number | undefined>; for (const k of ['A', 'X', 'Y', 'XD', 'YD']) if (rr[k] !== o[k]) rr[k] = undefined; }
          else r.A = r.X = r.Y = r.XD = r.YD = undefined;
        }
        if (mnem === 'BRA' || mnem === 'BRL' || mnem === 'JMP') this._directFlowEnds = true;
        break;
      case 'JML': case 'RTS': case 'RTL': case 'RTI':
        this._directFlowEnds = true; break;
    }
  }

  /**
   * Names a direct page operand after the mnemonic at its address, written `D_name` with a define of the byte in the
   * chunk. A name that would need another byte in the same chunk (another D) keeps the number.
   */
  private resolveDirect(obj: DirectByte): void {
    obj.label = this.defineSlotName(obj.address, obj.value, 'D_', 2);
  }

  /**
   * Names a field operand (FieldAddress) after the mnemonic at its slot address: `F_name` (absolute, 4 digits) or
   * `FL_name` (long, 6 digits), with a define of the operand as it was encoded.
   */
  private resolveField(obj: FieldAddress): void {
    if (obj.field === undefined) return;
    obj.label = obj.isShort
      ? this.defineSlotName(obj.field, obj.offset, 'F_', 4)
      : this.defineSlotName(obj.field, (obj.bank << 16) | obj.offset, 'FL_', 6);
  }

  /**
   * The name of the mnemonic at `address` with `prefix`, and its define in the chunk: `value` (the encoded operand)
   * less the label's own offset (`name+1`). Undefined when there is no mnemonic, or the chunk already has the define
   * with another value.
   */
  private defineSlotName(address: number, encoded: number, prefix: string, digits: number): string | undefined {
    const label = this._root.mnemonics[address];
    if (!label) return undefined;
    let value = encoded;
    let base = label;
    const ix = indexOfAny(label, RomProcessingConstants.OPERATORS);
    if (ix >= 0) {
      const n = parseInt(label.substring(ix + 1), 16);
      value -= label[ix] === '-' ? -n : n;
      base = label.substring(0, ix);
    }
    if (value < 0 || value >= 1 << (digits * 4)) return undefined;
    const key = `${prefix}${base}`;
    const hex = value.toString(16).toUpperCase().padStart(digits, '0');
    const defines = this._currentChunk!.mnemonics;
    if (defines[key] !== undefined && defines[key] !== hex) return undefined;
    defines[key] = hex;
    return `${prefix}${label}`;
  }

  /**
   * Hydrates registers with stored state
   */
  public hydrateRegisters(reg: Registers): void {
    this._stateManager.hydrateRegisters(this._romDataReader.position, reg);
  }

}