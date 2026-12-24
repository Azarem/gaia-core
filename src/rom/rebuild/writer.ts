import { 
  BinType, 
  AddressType, 
  Address, 
  RomProcessingConstants,
  ChunkFile, 
  AsmBlock, 
  StringMarker,
  TableEntry,
  Byte,
  Word,
  Long,
  TypedNumber,
  ModuleReference
} from '../../types';
import { DbEntryPoint, DbHeader, DbRoot } from '../../database';
import { RomProcessor as RebuildProcessor } from './processor';
import { Op } from '../../types/assembly';
import { CpuMode, MemoryMapMode } from '../../types/addressing';
import { dataRanges } from '../halves';
import { CrossBankCheck } from './cross-bank';
//import { ConditionBlock } from './assembler';
/**
 * The byte sum of the image the SNES sees: the largest power of two that fits, then the rest (itself mirrored up to a
 * power of two) repeated until it is as long as the first part.
 */
function mirroredSum(buf: Uint8Array, start: number, length: number): number {
  if (!length) return 0;
  let part = 1;
  while (part * 2 <= length) part *= 2;
  let sum = 0;
  for (let i = start; i < start + part; i++) sum += buf[i];
  const rest = length - part;
  if (!rest) return sum;
  let span = 1;
  while (span < rest) span *= 2;
  return sum + mirroredSum(buf, start + part, rest) * (part / span);
}

/**
 * The smallest size of at least `size` bytes that is a power of two, or a power of two plus a smaller one of at least
 * 1 Mbit. Emulators and tools mirror other sizes differently (some count whole Mbits only), so no header checksum
 * would be valid in all of them.
 */
function cartridgeSize(size: number): number {
  let whole = 1 << 10;
  while (whole < size) whole *= 2;
  const half = whole / 2;
  for (let rest = 0x20000; rest < half; rest *= 2) {
    if (half + rest >= size) return half + rest;
  }
  return whole;
}

/**
 * ROM writer (binary)
 * Converted from ext/GaiaLib/Rom/Rebuild/RomWriter.cs (subset: binary write only)
 */
export class RomWriter {
  public bpsPath?: string;
  public outBuffer?: Uint8Array;
  private romSize? : number;
  public readonly root: DbRoot;
  public readonly crossBank: CrossBankCheck;

  constructor(root: DbRoot) {
    this.root = root;
    this.crossBank = new CrossBankCheck(root);
  }

  public async repack(files: ChunkFile[], modules?: string[])
  : Promise<{ masterLookup: Record<string, AsmBlock>, files: ChunkFile[], header: any, romData: Uint8Array }> {
    // A pinnedOnly file type (filler) only holds space at its original location: without pinnedLayout it is left out.
    if (!this.root.config.pinnedLayout) files = files.filter(file => !file.type.pinnedOnly);
    const processor = new RebuildProcessor(this);
    const masterLookup = await processor.repack(files, modules);

    const header = this.writeHeaders(masterLookup);

    //await this.generatePatch();
    return { masterLookup, files, header, romData: this.outBuffer! };
  }

  public allocate(pages: number): void {
    if(this.root.config.memoryMode !== MemoryMapMode.Lo && (pages & 1) !== 0) pages++;
    const size = cartridgeSize(pages * RomProcessingConstants.PAGE_SIZE);
    let bits = 0;
    let target = 1 << 10; // 1KB

    while(target < size) {
      target <<= 1;
      bits++;
    }

    this.romSize = bits;
    this.outBuffer = new Uint8Array(size);
  }

  public writeHeaders(masterLookup: Record<string, AsmBlock>): any {
    const values = this.prepareHeaderValues();
    for (const header of this.root.headers) {
      if(header.condition && !eval(header.condition)) continue;
      this.writeHeader(header, values, masterLookup);
    }
    this.writeChecksum(values);
    return values;
  }

  public prepareHeaderValues(): any {
    const values = { ...this.root.config } as any;
    values.romSize = this.romSize;
    values.checksum = 0;
    values.compliment = 0xFFFF;
    values.mapMode = 0x20 
    | (values.cpuMode === CpuMode.Fast ? 0x10 : 0x00)
    | (values.memoryMode === MemoryMapMode.Hi ? 1 : values.memoryMode === MemoryMapMode.ExHi ? 5 : 0);
    return values;
  }


  public writeHeader(header: DbHeader, values: any, masterLookup: Record<string, AsmBlock>): void {
    const buf = this.outBuffer!;
    
    let pos = new Address(header.bank, header.address, this.root.config.memoryMode).toLocation();

    for (const part of header.parts) {
      let type = part.type;
      // config.json overrides a part's default value; a number given in config.json (or as the default) is written as is
      const configValue = values[part.name];
      let value = configValue ?? part.value ?? (type === 'string' ? '' : 0);
      const rawNumber = typeof value === 'number' && (configValue !== undefined || part.value !== undefined);
      let size = part.size;

      if(!size) {
        if(!type) {
          //Try to infer the type/size from the value
          if(typeof value === 'string') throw new Error(`String size for ${part.name} is not specified`);
          if(typeof value === 'number') {
            if(value <= 0xFF) {
              size = 1;
              type = 'byte';
            }
            else {
              size = 2;
              type = 'word';
            }
          }
        } else {
          switch(type) {
            case 'byte': size = 1; break;
            case 'word': case 'entry': size = 2; break;
            case 'string': throw new Error(`String size for ${part.name} is not specified`); break;
            default: throw new Error(`Invalid type ${type} for ${part.name}`);
          }
        }
      }

      switch(part.type) {
        case 'string':
          value = value.toString();
          value = value.length > size ? value.substring(0, size) : value.padEnd(size, ' ');
          this.writeAscii(value, pos);
          break;

        case 'byte':
          buf[pos] = value & 0xFF;
          break;

        case 'entry':
          // a label resolves to its address; a number from config.json ("nativeAbort": 63232) is the vector word itself;
          // a vector with no value, or whose label does not exist, is written as 0 (not the address of location 0)
          if(typeof value === 'string') {
            const location = value === '' ? undefined : masterLookup[value.toUpperCase()]?.location;
            value = location === undefined ? 0
              : Address.fromLocation(location, this.root.config.memoryMode, this.root.config.cpuMode).toInt();
          } else if(typeof value === 'number' && !rawNumber && value !== 0) {
            value = Address.fromLocation(value, this.root.config.memoryMode, this.root.config.cpuMode).toInt();
          }

        case 'word':
          buf[pos] = value & 0xFF;
          buf[pos + 1] = (value >> 8) & 0xFF;
          break;

      }

      part.value = value;
      part.size = size;
      part.type = type;

      pos += size;
    }

    // //let pos = this.root.config.memoryMode === MemoryMapMode.Lo ? 0x7FB0 : 0xFFB0;
    // this.writeAscii(this.makerCode.padEnd(6, ' '), pos); 
    // pos += 6;
    // for (let i = 0; i < 10; i++) buf[pos++] = 0;
    // this.writeAscii(this.cartName.toUpperCase().padEnd(21, ' '), pos); 
    // pos += 21;
    // buf[pos++] = 0x20  // map mode
    //   | (this.root.config.cpuMode === CpuMode.Fast ? 0x10 : 0x00)
    //   | (this.root.config.memoryMode === MemoryMapMode.Hi ? 1 : this.root.config.memoryMode === MemoryMapMode.ExHi ? 5 : 0);
    // buf[pos++] = this.root.config.chipset; // chipset
    // buf[pos++] = this.romSize!; // ROM size
    // buf[pos++] = this.root.config.ramSize; // RAM size
    // buf[pos++] = 0x01; // country
    // buf[pos++] = 0x33; // dev id
    // buf[pos++] = 0x00; // version
  }

  public writeChecksum(values: any): void {
    const buf = this.outBuffer!;

    // Summed with the checksum 0 and the complement $FFFF, as writeHeaders left them
    const sum = mirroredSum(buf, 0, buf.length) & 0xFFFF;
    const comp = sum ^ 0xFFFF;

    for(const header of this.root.headers) {
      if(header.condition && !eval(header.condition)) continue;
      let pos = new Address(header.bank, header.address, this.root.config.memoryMode).toLocation();
      for(const part of header.parts) {
        if(part.name === 'checksum') {
          buf[pos] = sum & 0xFF;
          buf[pos + 1] = (sum >> 8) & 0xFF;
        } else if(part.name === 'compliment') {
          buf[pos] = comp & 0xFF;
          buf[pos + 1] = (comp >> 8) & 0xFF;
        }
        pos += part.size;
      }
    }
  
    values.checksum = sum;
    values.compliment = comp;
  }

  // private async generatePatch(): Promise<void> {
  //   const flips = this._projectRoot.flipsPath;
  //   if (!flips) return;
  //   if (typeof process === 'undefined' || !process.versions?.node) return;
  //   const { spawn } = await import('child_process');
  //   const { resolve } = await import('path');
  //   this.bpsPath = `${this._projectRoot.baseDir}/${this._projectRoot.name}.bps`;
  //   await new Promise<void>((resolvePromise) => {
  //     const p = spawn(flips, ['--create', '--bps', `${this._projectRoot.romPath}`, `${this.romPath}`, `${this.bpsPath}`], {
  //       stdio: ['ignore', 'pipe', 'pipe']
  //     });
  //     p.on('close', () => resolvePromise());
  //   });
  // }

  public writeEntryPoints(asmFiles: ChunkFile[]): void {
    const buf = this.outBuffer!;
    
    // Entry point fixups
    const entryBlocks = (asmFiles
      .filter(x => (x.bank ?? -1) === 0)
      .flatMap(x => x.parts || [])
      .filter(b => !!b.label)) as { label?: string; location: number }[];

    for (const ep of this.root.config.entryPoints) {
      const match = entryBlocks.find(b => b.label === ep.name);
      if (match) {
        let location = match.location;
        if(this.root.config.memoryMode === MemoryMapMode.Lo) location += RomProcessingConstants.PAGE_SIZE;
        buf[ep.location] = location & 0xFF;
        buf[ep.location + 1] = (location >> 8) & 0xFF;
      }
    }
  }

  // public writeTransform(location: number, value: number, size?: number): void {
  //   const buf = this.outBuffer!;

  //   // Determine size based on value range if not explicitly provided
  //   if (size === undefined) {
  //     if (value <= 0xFF) {
  //       size = 1; // byte
  //     } else if (value <= 0xFFFF) {
  //       size = 2; // ushort 
  //     } else if (value <= 0xFFFFFF) {
  //       size = 3; // uint (3 bytes)
  //     } else {
  //       size = 4; // full uint (4 bytes, though C# version only uses 3)
  //     }
  //   }

  //   // Write bytes based on size
  //   switch (size) {
  //     case 1: // byte
  //       buf[location] = value & 0xFF;
  //       break;
  //     case 2: // ushort
  //       buf[location] = value & 0xFF;
  //       buf[location + 1] = (value >> 8) & 0xFF;
  //       break;
  //     case 3: // uint (3 bytes as per C# version)
  //       buf[location] = value & 0xFF;
  //       buf[location + 1] = (value >> 8) & 0xFF;
  //       buf[location + 2] = (value >> 16) & 0xFF;
  //       break;
  //     case 4: // full uint
  //       buf[location] = value & 0xFF;
  //       buf[location + 1] = (value >> 8) & 0xFF;
  //       buf[location + 2] = (value >> 16) & 0xFF;
  //       buf[location + 3] = (value >> 24) & 0xFF;
  //       break;
  //     default:
  //       throw new Error(`Invalid size ${size} for writeTransform`);
  //   }
  // }

  public async writeFile(file: ChunkFile, fileLookup: Record<string, number>, fileSizes?: Record<string, number>): Promise<number> {
    // a split file is put together first, then copied piece by piece
    const joined = file.split && file.rawData ? new Uint8Array(file.size) : undefined;
    const start = joined ? 0 : file.location;
    let pos = start;
    const buf = joined ?? this.outBuffer!;

    if (file.rawData) {
      // Write type-specific headers
      const data = file.rawData;
      let remain = file.size;
      let srcPos = 0;

      if (file.compressed !== true) {
        if (file.type.header === -2) {
          remain -= 2;
          buf[pos++] = remain & 0xFF;
          buf[pos++] = (remain >> 8) & 0xFF;
        } else if (file.type.header > 0) {
          remain -= file.type.header;
          for (let i = 0; i < file.type.header; i++) buf[pos++] = data[srcPos++];
        }
      }

      //Write null compression header
      if (file.compressed === false) {
        remain -= 2;
        const size = (0 - remain) & 0xFFFF;
        buf[pos++] = size & 0xFF;
        buf[pos++] = (size >> 8) & 0xFF;
      }

      // Copy the rest
      while (remain > 0) {
        buf[pos++] = data[srcPos++];
        remain--;
      }

      if (joined) {
        let at = 0;
        for (const [from, to] of dataRanges(file.location, file.size, true)) {
          this.outBuffer!.set(joined.subarray(at, at + to - from), from);
          at += to - from;
        }
      }
    } else {
      // Handle assembly parts
      if (file.parts && file.parts.length > 0) {
        // For safety, ensure first block location matches file location when present
        if (file.parts[0].location !== file.location && (file.location || 0) !== 0) {
          throw new Error('Assembly was not based properly');
        }
        
        // Parse assembly parts
        RomWriter.parseAssembly(this.root, file.parts, fileLookup, file.includeLookup!, this.outBuffer!, file.base, this.crossBank, fileSizes);
      }
    }

    return pos - start;
  }

  // No address mapping required: layout assigns absolute file offsets

  private writeAscii(text: string, pos: number): void {
    const buf = this.outBuffer!;
    for (let i = 0; i < text.length; i++) buf[pos + i] = text.charCodeAt(i) & 0xFF;
  }

  /**
   * Parse assembly blocks and write binary data to output buffer
   * Converted from ext/GaiaLib/Rom/Rebuild/RomWriter.cs ParseAssembly method
   */
  public static parseAssembly(root: DbRoot, blocks: AsmBlock[], fileLookup: Record<string, number>, includeLookup: Record<string, AsmBlock>, outBuffer: Uint8Array, addrOffset?: number, crossBank?: CrossBankCheck, fileSizes?: Record<string, number>): void {
    if (!blocks) {
      throw new Error('Assembly has not been parsed');
    }

    let bix = 0;
    const rootLoc = Object.keys(fileLookup ?? {}).length > 0 ? blocks[0].location : 0;

    for (const block of blocks) {
      let position = block.location; // Always start at block's absolute location

      const objList = block.objList;
      let oix = 0;
      let opos = 0;

      // Process each object in the block's object list
      const processObject = (obj: unknown, parentOp?: Op, operandIndex = 0): void => {
        let currentObj = obj;

        while (true) { // Top: label equivalent
          if (Array.isArray(currentObj)) {
            for (const obj of currentObj) {
              processObject(obj, parentOp, operandIndex);
            }
            break;
          } else if (currentObj instanceof TableEntry) {
            currentObj = currentObj.object;
            continue;
          } else if (currentObj instanceof Op) {
            const op = currentObj as Op;
            outBuffer[position++] = op.code & 0xFF;
            opos += op.size;

            for (let i = 0; i < op.operands.length; i++) processObject(op.operands[i], op, i);
            break;
          } else if (currentObj instanceof ModuleReference) {
            // `!label`: the module member type writes the value. A label naming a file gives its size too
            const ref = currentObj;
            let name = ref.label;
            const dotIx = name.indexOf('.');
            if (dotIx > 0) name = name.substring(dotIx + 1);
            const upper = name.toUpperCase();
            const local = includeLookup[upper];
            const location = local ? local.location : fileLookup[upper];
            if (location === undefined) throw new Error(`Unknown label '!${ref.label}' in ${block.label ?? block.file.name}`);
            const size = local ? undefined : fileSizes?.[upper];
            const bytes = ref.type.write({ location, size }, position, {
              part: { location: ref.part?.location ?? block.location },
              members: [],
              pinned: root.config.pinnedLayout === true,
              memoryMode: root.config.memoryMode,
              address: at => Address.fromLocation(at, root.config.memoryMode, root.config.cpuMode, root.config.bankMirror).toInt(),
            });
            if (bytes.length !== ref.size) throw new Error(`Member type ${ref.typeName} wrote ${bytes.length} bytes for '!${ref.label}', not ${ref.size}`);
            for (let i = 0; i < bytes.length; i++) outBuffer[position + i] = bytes[i] & 0xFF;
            position += bytes.length;
            opos += bytes.length;
            break;
          } else if (currentObj instanceof Uint8Array) {
            const arr = currentObj as Uint8Array;
            for (let i = 0; i < arr.length; i++) {
              outBuffer[position + i] = arr[i];
            }
            position += arr.length;
            opos += arr.length;
            break;
          } else if (typeof currentObj === 'string') {
            const str = currentObj as string;
            let label = str;

            let ix = 0;
            while (ix < label.length && (RomProcessingConstants.ADDRESS_SPACE.includes(label[ix]) || RomProcessingConstants.BYTE_OF_ADDRESS.includes(label[ix]))) {
              ix++;
            }

            if (ix > 0) {
              label = label.substring(ix);
            }

            // bank-mirror suffix ($@label.bC0, #$^label.bC0): high bits of the bank byte the original ROM used
            let bankMirror: number | null = null;
            const mirrorMatch = RomProcessingConstants.BANK_MIRROR_REGEX.exec(label);
            if (mirrorMatch) {
              bankMirror = parseInt(mirrorMatch[1], 16) & 0xC0;
              label = label.substring(0, label.length - mirrorMatch[0].length);
            }

            let loc: number;
            const isRelative = parentOp &&
              (parentOp.mode === 'PCRelative' || 
               parentOp.mode === 'PCRelativeLong');

            const operatorIdx = RomWriter.indexOfAny(label, RomProcessingConstants.OPERATORS);
            let offset: number | null = null;
            let useMarker = false;

            if (operatorIdx > 0) {
              if (label[operatorIdx + 1] === 'M') {
                useMarker = true;
              } else {
                offset = parseInt(label.substring(operatorIdx + 1), 16);
                if (label[operatorIdx] === '-') {
                  offset = -offset;
                }
              }
              label = label.substring(0, operatorIdx);
            }

            const dotIx = label.indexOf('.');
            if(dotIx > 0) label = label.substring(dotIx + 1);

            // Search local labels first
            const labelUpper = label.toUpperCase();
            const target = includeLookup[labelUpper];

            if (target) loc = target.location;
            else if ((loc = fileLookup[labelUpper] ?? -1) < 0) {
              // Handle direct hex values
              if (label.startsWith('#')) {
                label = label.substring(1);
              }
              if (label.startsWith('$')) {
                label = label.substring(1);
              }

              if (isRelative && label.length > 4) {
                throw new Error(`Invalid relative operand '${label}'`);
                //const off = parseInt(label, 16) - (block.location + opos);
                //currentObj = parentOp?.size === 2 ? (off & 0xFF) : (off & 0xFFFF);
                //continue; // goto Top
              } else {
                let num: number;
                switch (label.length) {
                  case 1:
                  case 2:
                    currentObj = new Byte(parseInt(label, 16));
                    continue;
                  case 3:
                  case 4:
                    currentObj = new Word(parseInt(label, 16));
                    continue;
                  case 5:
                  case 6:
                    currentObj = new Long(parseInt(label, 16));
                    continue;
                  default:
                    throw new Error(
                      `Invalid operand '${label}'` +
                      (parentOp ? ` (${parentOp.mnem} ${parentOp.mode})` : '')
                    );
                }
              }
            }

            let type = isRelative ? (parentOp?.size === 3 ? AddressType.WRelative : AddressType.Relative) : Address.typeFromCode(str[0]);
            if (type === AddressType.Unknown) {
              type = parentOp?.size === 4 ? AddressType.Address
                : parentOp?.size === 2 ? AddressType.Unknown : AddressType.Offset;
            }

            if (addrOffset === undefined && (isRelative || type === AddressType.Offset)) {
              crossBank?.check(block, parentOp, operandIndex, label, target, loc);
            }

            if (isRelative) {
              loc -= block.location + opos;
              if(type === AddressType.WRelative && Math.abs(loc) > 0x7FFF || type === AddressType.Relative && (loc < -0x80 || loc > 0x7F)) {
                throw new Error(`Relative out of range in ${block.label}: ${parentOp?.mnem} '${label}' (${loc})`);
              }
              // if (type === AddressType.Unknown && !(loc < 0x80 || loc >= 0x3FFF80)) {
              //   throw new Error('Relative out of range');
              // }
            }

            if (offset !== null) {
              loc += offset;
            } else if (useMarker && target instanceof AsmBlock) {
              // The marker keeps the size of its block where it was written. Summing the objects before it would count
              // an operand held as text (the `03C8` of a string command's Offset) by its characters, not its 2 bytes.
              const marker = target.objList.find(part => RomWriter.isStringMarker(part)) as StringMarker | undefined;
              if (marker) loc += marker.offset;
            }

            if(addrOffset !== undefined) {
              loc += addrOffset;
              loc -= rootLoc;
            } else if(!isRelative && type !== AddressType.Location) {
              const address = Address.fromLocation(loc, root.config.memoryMode, root.config.cpuMode, root.config.bankMirror);
              loc = address.toInt();
              if (bankMirror !== null) loc = (loc & 0x3FFFFF) | (bankMirror << 16);
            }

            switch (type) {
              case AddressType.Offset:

              case AddressType.WRelative:
                currentObj = new Word(loc);
                continue;
              case AddressType.Bank:
                currentObj = new Byte(loc >> 16);
                continue;
              case AddressType.LowByte:
                currentObj = new Byte(loc & 0xFF);
                continue;
              case AddressType.HighByte:
                currentObj = new Byte((loc >> 8) & 0xFF);
                continue;
              case AddressType.WBank:
                currentObj = new Word(loc >> 16);
                continue;
              case AddressType.Address:
              case AddressType.Location:
                currentObj = new Long(loc);
                continue;
              case AddressType.Unknown:
              case AddressType.Relative:
              default:
                currentObj = new Byte(loc);
                continue;
            }
            
          } else if (currentObj instanceof TypedNumber) {
            let value = currentObj.value;
            for (let i = 0; i < currentObj.size; i++) {
              outBuffer[position++] = value & 0xFF;
              value >>= 8;
              if(!parentOp) opos++;
            }
            break;
          } else if (typeof currentObj === 'number') {
            const num = currentObj as number;
            const size = parentOp?.size ?? 0;
            
            if (num <= 0xFF && size <= 2) {
              // byte
              outBuffer[position] = num & 0xFF;
              position++;
              if(!parentOp) opos++;
            } else if (num <= 0xFFFF && size <= 3) {
              // ushort
              outBuffer[position] = num & 0xFF;
              outBuffer[position + 1] = (num >> 8) & 0xFF;
              position += 2;
              if(!parentOp) opos += 2;
            } else if (num <= 0xFFFFFF && size <= 4) {
              // 3-byte
              outBuffer[position] = num & 0xFF;
              outBuffer[position + 1] = (num >> 8) & 0xFF;
              outBuffer[position + 2] = (num >> 16) & 0xFF;
              position += 3;
              if(!parentOp) opos += 3;
            } else {
              // 4-byte
              outBuffer[position] = num & 0xFF;
              outBuffer[position + 1] = (num >> 8) & 0xFF;
              outBuffer[position + 2] = (num >> 16) & 0xFF;
              outBuffer[position + 3] = (num >> 24) & 0xFF;
              position += 4;
              if(!parentOp) opos += 4;
            }
            break;
          } else if (RomWriter.isStringMarker(currentObj)) {
            // StringMarker - no operation needed
            break;
          } else {
            throw new Error(`Unable to process '${currentObj}'`);
          }
        }
      };

      for (const obj of objList) {
        oix++;
        processObject(obj);
      }

      // Position management no longer needed since we use absolute locations

      bix++;
    }
  }

  /**
   * Helper method to find index of any character from an array in a string
   */
  public static indexOfAny(str: string, chars: string[]): number {
    for (let i = 0; i < str.length; i++) {
      if (chars.includes(str[i])) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Helper method to check if an object is a StringMarker
   */
  public static isStringMarker(obj: unknown): obj is StringMarker {
    return typeof obj === 'object' && obj !== null && 'offset' in obj;
  }

  public static isTableEntry(obj: unknown): obj is TableEntry {
    return typeof obj === 'object' && obj !== null && 'location' in obj && 'object' in obj;
  }
}


