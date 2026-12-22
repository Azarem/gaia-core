import { AddressType, Address } from '../../types';
import { BlockReaderConstants, RomProcessingConstants } from '../../types/constants';
import type { DbRoot } from '../../database';
import { ChunkFileUtils } from '../../types/files';
import type { ChunkFile } from '../../types/files';

/**
 * Manages references, chunks, and markers during ROM analysis
 * Converted from GaiaLib/Rom/Extraction/ReferenceManager.cs
 */
export class ReferenceManager {
  public readonly structTable = new Map<number, string>();
  public readonly markerTable = new Map<number, number>();
  public readonly nameTable = new Map<number, string>();
  public readonly fileTable = new Map<number, string>();
  private readonly root: DbRoot;

  /**
   * Prepended to every auto-generated name (`{type}_{loc}`, `loc_{loc}`, `code_{loc}`).
   * Empty for the shared, ROM-wide manager. Isolated managers (compressed struct files whose locations
   * are 0-oriented to the file) use `{fileName}_` so generated names are unique across files.
   */
  public readonly namePrefix: string;

  constructor(root: DbRoot, namePrefix: string = '') {
    if (!root) {
      throw new Error('root cannot be null');
    }
    this.root = root;
    this.namePrefix = namePrefix;
  }

  /**
   * Applies the manager's generated-name prefix. Only for generated names, never for user-supplied ones.
   */
  public prefixName(generatedName: string): string {
    return this.namePrefix + generatedName;
  }

  // Struct management
  public tryGetStruct(location: number): { found: boolean; chunkType?: string, rawType?: string, isSoft?: boolean, isRaw?: boolean } {
    let chunkType = this.structTable.get(location);
    if(!chunkType) return { found: false };
    const { name, isSoft, isRaw } = RomProcessingConstants.stripMarkers(chunkType);
    return { found: true, chunkType: name, rawType: chunkType, isSoft, isRaw };
  }

  public tryAddStruct(location: number, chunkType: string): boolean {
    const existingStruct = this.tryGetStruct(location);
    const isSoft = chunkType[0] === '~';
    if (existingStruct.isSoft === false || (existingStruct.found && isSoft)) {
      return false;
    }

    this.structTable.set(location, chunkType);
    return true;
  }

  public containsStruct(location: number): boolean {
    return this.structTable.has(location);
  }

  // Name management
  public tryGetName(location: number): { found: boolean; referenceName?: string; isSoft?: boolean } {
    let referenceName = this.nameTable.get(location);
    const found = referenceName !== undefined;
    let isSoft : boolean | undefined;
    if(referenceName) {
      if(referenceName[0] === '~') {
        isSoft = true;
        referenceName = referenceName.substring(1);
      }
      else isSoft = false;
    }
    return { found, referenceName, isSoft };
  }

  public tryAddName(location: number, referenceName: string): boolean {
    const existingName = this.tryGetName(location);
    const isSoft = referenceName[0] === '~';
    if (existingName.isSoft === false || (existingName.found && isSoft)) {
      return false;
    }
    this.nameTable.set(location, referenceName);
    return true;
  }

  // Marker management
  public tryGetMarker(location: number): { found: boolean; offset?: number } {
    const offset = this.markerTable.get(location);
    return { found: offset !== undefined, offset };
  }

  public setMarker(location: number, offset: number): void {
    this.markerTable.set(location, offset);
  }

  // Label creation
  public createBranchLabel(location: number): string {
    // const adrs = Address.fromInt(location, this.root.config.memoryMode);
    // const name = `loc_${adrs.toString()}`;
    const name = this.prefixName(`loc_${location.toString(16).toUpperCase().padStart(6, '0')}`);
    this.nameTable.set(location, name);
    return name;
  }

  public createTypeName(type: string, location: number): string {
    let name = type.replaceAll('-', '_').replaceAll(' ', '_').toLowerCase();
    const isSoft = name[0] === '~';
    if(isSoft) name = name.substring(1);
    const isRaw = name[name.length - 1] === '!';
    if(isRaw) name = name.substring(0, name.length - 1);

    if (name === "branch") name = 'loc';
    
    // Handle pointer characters
    while (name.length > 0 && BlockReaderConstants.POINTER_CHARACTERS.includes(name[0])) {
      name = name.substring(1) + '_list';
    }

    //const adrs = Address.fromInt(location, this.root.config.memoryMode);
    //return `${name}_${adrs.toString()}`;
    return this.prefixName(`${name}_${location.toString(16).toUpperCase().padStart(6, '0')}`);
  }

  /**
   * Name for an instruction-level label that has no entry in the name table (`code_{loc}`).
   */
  public createCodeLabel(location: number): string {
    return this.prefixName(`code_${location.toString(16).toUpperCase().padStart(6, '0')}`);
  }

  /**
   * Name for a table entry that has no entry in the name table (`loc_{loc}`). Not registered.
   */
  public createLocationFallbackName(location: number): string {
    return this.prefixName(`loc_${location.toString(16).toUpperCase().padStart(6, '0')}`);
  }

  public createFallbackName(location: number): string {
    const fileMatch = this.root.files.find(x => x.contains(location));

    if (fileMatch) {
      const offset = location - fileMatch.start;
      return fileMatch.name + (offset !== 0 ? `+${offset.toString(16).toUpperCase()}` : '');
    }

    // const adrs = Address.fromInt(location, this.root.config.memoryMode);
    // return adrs.toString(); 
    return location.toString(16).toUpperCase().padStart(6, '0');
  }

  /**
   * Finds a reference location by its assigned name.
   */
  public findLocationByName(name: string): number | undefined {
    for (const [loc, refName] of this.nameTable) {
      if (refName === name) {
        return loc;
      }
    }
    return undefined;
  }

  public resolveName(location: number, type: AddressType, isBranch: boolean, block?: ChunkFile, snes?: number): string {
    const prefix = Address.codeFromType(type);
    let name: string | undefined;
    let label: string | undefined;
    let isFallback = false;
    const referenced = location;

    // Handle rewrites first
    const rewrite = !block?.compressed ? this.root.rewrites[location] : undefined;
    if (rewrite !== undefined) {
      name = this.tryGetName(rewrite).referenceName;
      if (!name) throw new Error(`Rewrite reference not found for location ${location.toString(16).toUpperCase().padStart(6, '0')}`);
      label = this.processClosestMatch(location, rewrite);
      location = rewrite;
    }

    //name = ChunkFileUtils.isOutside(block, resolvedLocation) && this.fileTable.get(resolvedLocation) || null;
    // if(block) {
    //   name = this.fileTable.get(block.location);
    //   if(name && block.includes?.has(name)) name = undefined;
    // }
    
    const partMatch = block?.parts?.find(y => location >= y.location && location < y.location + y.size);
    const targetBlock = partMatch ? undefined : this.root.blocks.find(x => x.parts.find(y => y.start <= location && y.end > location));

    // Try to get existing reference
    if (!name) name = (partMatch?.location === location ? partMatch.label : undefined) ?? this.tryGetName(location).referenceName;

    if (!name) {
      if (isBranch) name = this.createBranchLabel(location);
      else {
        const closestReference = this.findClosestReference(location);
        if (closestReference) { name = closestReference.name; label = closestReference.label; location = closestReference.location; }
        else { name = this.createFallbackName(location); isFallback = true; }
      }
    }

    if (name[0] === '~') name = name.substring(1);

    // A 3-byte reference with no label to point at: write the address the ROM encoded. The fallback name is a
    // file-offset hex string, which the rebuild writer would read as a SNES address (wrong bank in HiROM).
    if (isFallback && snes !== undefined && type === AddressType.Address && /^[0-9A-F]+$/.test(name)) {
      return `${prefix || ''}${snes.toString(16).toUpperCase().padStart(6, '0')}`;
    }

    // A 2-byte reference with no label to point at: write the operand the ROM encoded (its low 16 bits). The fallback
    // name is a file-offset hex string, which the rebuild writer would read as a 3-byte address.
    if (isFallback && type === AddressType.Offset && /^[0-9A-F]+$/.test(name)) {
      return Address.fromLocation(referenced, this.root.config.memoryMode, this.root.config.cpuMode).offset.toString(16).toUpperCase().padStart(4, '0');
    }

    const blockName = targetBlock && targetBlock.name !== block?.name && (targetBlock.location !== location || targetBlock.name !== name) ? targetBlock.name + '.' : '';

    return `${prefix || ''}${blockName}${name}${label || ''}${this.bankMirrorSuffix(referenced, type, snes)}`;
  }

  /**
   * Bank-mirror suffix for a 3-byte reference (`.b00`, `.b40`, `.b80`, `.bC0`). The SNES reaches every ROM bank
   * through several mirrors; the rebuild writer derives the bank byte from the label's ROM location
   * (`Address.fromLocation`). When the game encoded another mirror, the suffix tells the writer which high bits
   * (bank & $C0) to keep, so the rebuild is byte-exact. Empty when the writer's choice already matches.
   * With config.bankMirror, a reference to the bank alone (`^label`, `*label`) gets the suffix too.
   */
  public bankMirrorSuffix(location: number, type: AddressType, snes?: number): string {
    if (snes === undefined) return '';
    const bankOnly = type === AddressType.Bank || type === AddressType.WBank;
    if (type !== AddressType.Address && !(bankOnly && this.root.config.bankMirror !== undefined)) return '';
    const written = Address.fromLocation(location, this.root.config.memoryMode, this.root.config.cpuMode, this.root.config.bankMirror).bank;
    const encoded = (snes >> 16) & 0xFF;
    if ((written & 0xC0) === (encoded & 0xC0)) return '';
    return `${RomProcessingConstants.BANK_MIRROR_SUFFIX}${(encoded & 0xC0).toString(16).toUpperCase().padStart(2, '0')}`;
  }

  public findClosestReference(location: number): { name: string; label: string; location: number } | undefined {
    let closestDistance = BlockReaderConstants.REF_SEARCH_MAX_RANGE;
    let name: string | undefined;
    let closestLocation: number | undefined;

    for (const [entryKey, entryValue] of this.nameTable) {
      if (entryKey > location) continue;

      const distance = location - entryKey;
      if (distance >= closestDistance) continue;

      closestDistance = distance;
      name = entryValue;
      closestLocation = entryKey;

      if (closestDistance === 1) break;
    }

    return name ? { name, label: this.processClosestMatch(location, closestLocation!), location: closestLocation! } : undefined;
  }

  // private processRewrite(location: number, rewrite: number): { location: number; label?: string } {
  //   const offset = location - rewrite;
  //   const cmd = offset < 0 ? '-' : '+';
  //   const absOffset = Math.abs(offset);

  //   let label: string | undefined;
  //   const structType = this.tryGetStruct(rewrite);
  //   const isString = structType.found && this.root.stringTypes[structType.chunkType!];
    
  //   if (isString) {
  //     this.markerTable.set(rewrite, absOffset);
  //     this.markerTable.set(location, absOffset);
  //     label = cmd === '-' ? BlockReaderConstants.NEGATIVE_MARKER_FORMAT : BlockReaderConstants.MARKER_FORMAT;
  //   } else {
  //     const formatString = cmd === '-' ? BlockReaderConstants.NEGATIVE_OFFSET_FORMAT : BlockReaderConstants.OFFSET_FORMAT;
  //     label = formatString.replace('{0:X}', absOffset.toString(16).toUpperCase());
  //   }

  //   return { location: rewrite, label };
  // }

  public processClosestMatch( location: number, closestLocation: number ) : string {
    const offset = location - closestLocation;
    if(!offset) return '';

    let structType = this.tryGetStruct(closestLocation);

    if(!structType.found) {
      let structDistance = BlockReaderConstants.REF_SEARCH_MAX_RANGE;
      let structName: string | undefined;
      let structLocation: number | undefined;

      for (const [entryKey, entryValue] of this.structTable) {
        if (entryKey > closestLocation) continue;

        const distance = closestLocation - entryKey;
        if (distance >= structDistance) continue;

        structDistance = distance;
        structName = entryValue;
        structLocation = entryKey;

        if (structDistance === 1) break;
      }

      if (structName) {
        const { name, isSoft, isRaw } = RomProcessingConstants.stripMarkers(structName);
        structType = { found: true, chunkType: name, isSoft, isRaw };
      }
    }

    const isString = structType.found && this.root.stringTypes[structType.chunkType!];

    if (isString) {
      if(offset < 0) throw new Error('String offset is negative, unable to mark');
      this.markerTable.set(closestLocation, offset);
      this.markerTable.set(location, offset);
      return BlockReaderConstants.MARKER_FORMAT;
    } else {
      return `${offset < 0 ? '-' : '+'}${Math.abs(offset).toString(16).toUpperCase()}`;
    }
  }
} 