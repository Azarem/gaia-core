/**
 * Structure definition
 * Converted from GaiaLib/Types/StructDef.cs
 */
export interface StructDef {
  name: string;
  parts: unknown[];
  location: number;
} 

/**
 * Set on a parsed list of a delimited struct type (not enumerable) when the list stopped before its delimiter at a
 * location another reference points at: the rest of the list is then its own entry, and the ROM has no delimiter
 * between the two. The writer closes such an array with `]!`, which the rebuild writes without a delimiter.
 */
export const LIST_CUT = Symbol('listCut');

export function isListCut(arr: unknown[]): boolean {
  return (arr as unknown as { [LIST_CUT]?: boolean })[LIST_CUT] === true;
}

export function markListCut(arr: unknown[]): void {
  Object.defineProperty(arr, LIST_CUT, { value: true, enumerable: false, configurable: true });
}

/**
 * Set on a parsed list of a delimited struct type (not enumerable) when the list ended at its delimiter: where the
 * delimiter is and the list's struct type. A pointer to that location is an empty list of the same type (the tail
 * of this one), which the block reader then reads as its own entry.
 */
export const LIST_DELIMITER = Symbol('listDelimiter');

/**
 * Set on a list of plain values whose count an earlier member of its struct holds (`Byte[@1]`, not enumerable): the
 * writer puts it on one line, `[ #00, #03 ]`.
 */
export const COUNTED_VALUES = Symbol('countedValues');

export function isCountedValues(arr: unknown[]): boolean {
  return (arr as unknown as { [COUNTED_VALUES]?: boolean })[COUNTED_VALUES] === true;
}

export function markCountedValues(arr: unknown[]): void {
  Object.defineProperty(arr, COUNTED_VALUES, { value: true, enumerable: false, configurable: true });
}

export function getListDelimiter(arr: unknown[]): { location: number; type: string } | undefined {
  return (arr as unknown as { [LIST_DELIMITER]?: { location: number; type: string } })[LIST_DELIMITER];
}

export function markListDelimiter(arr: unknown[], location: number, type: string): void {
  Object.defineProperty(arr, LIST_DELIMITER, { value: { location, type }, enumerable: false, configurable: true });
}
