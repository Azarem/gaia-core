/**
 * COP instruction definition
 * Converted from GaiaLib/Database/CopDef.cs
 */
export class CopDef {
  public id: number;
  public name: string;
  public parts: CopPart[];
  public halt: boolean;
  public conditions?: CopCondition[];

  constructor(data: Partial<CopDef>) {
    if(!data.name) throw new Error('Name is required');
    if(typeof data.id !== 'number') throw new Error('ID is required');

    this.name = data.name;
    this.id = data.id;
    this.parts = data.parts ?? [];
    this.halt = data.halt ?? false;
    this.conditions = data.conditions ?? [];

    for (const parts of [this.parts, ...this.conditions.map(c => c.parts)]) validateCopParts(this.name, parts);
  }
}

export interface CopCondition {
  offset: number;
  value: number;
  parts: CopPart[];
  logic?: string;
}

/**
 * One operand of a COP command: a type name (`Byte`, `Word`, `&Code`, `@Code`, `Address`, with bank hints), or a list
 * of operands whose length the operands themselves give:
 *
 * - `{ "repeat": ["&Code"], "count": "@1-@0+1" }`: as many items as the expression says. `@N` is the value of
 *   part N of the command (0 = the first after the id, decimal), a `Byte` or `Word` before the list.
 * - `{ "repeat": ["Word"], "until": [{ "mask": 32768, "value": 32768 }, { "mask": 61440, "value": 0 }] }`: items
 *   until one whose first operand matches one of the conditions (`operand & mask === value`). That item is the last
 *   one of the list. The first part of the item must be a `Byte` or `Word`.
 *
 * The rebuild needs nothing: it writes the operands as the text has them.
 */
export type CopPart = string | CopList;

export interface CopList {
  repeat: string[];
  count?: string;
  until?: { mask: number; value: number }[];
}

/** Upper bound on the items of one list, against a wrong definition that would read through the bank. */
export const COP_LIST_MAX = 256;

const PLAIN = /^(Byte|Word)$/i;

function validateCopParts(name: string, parts: CopPart[]): void {
  parts.forEach((part, index) => {
    if (typeof part === 'string') return;
    if (!Array.isArray(part.repeat) || !part.repeat.length || part.repeat.some(p => typeof p !== 'string'))
      throw new Error(`COP ${name}: a list needs "repeat" with one or more operand types`);
    if ((part.count === undefined) === (part.until === undefined))
      throw new Error(`COP ${name}: a list needs either "count" or "until"`);
    if (part.until !== undefined) {
      if (!PLAIN.test(part.repeat[0])) throw new Error(`COP ${name}: the first part of an "until" list must be Byte or Word`);
      if (!Array.isArray(part.until) || !part.until.length || part.until.some(c => typeof c?.mask !== 'number' || typeof c?.value !== 'number'))
        throw new Error(`COP ${name}: "until" needs conditions { "mask", "value" }`);
    }
    if (part.count !== undefined) {
      if (typeof part.count !== 'string' || !/^\s*(@\d+|\d+)(\s*[+-]\s*(@\d+|\d+))*\s*$/.test(part.count))
        throw new Error(`COP ${name}: "count" must be a sum of @N and numbers, such as "@1-@0+1"`);
      for (const m of part.count.matchAll(/@(\d+)/g)) {
        const n = Number(m[1]);
        if (n >= index || typeof parts[n] !== 'string' || !PLAIN.test(parts[n] as string))
          throw new Error(`COP ${name}: "count" refers to @${n}, which must be a Byte or Word before the list`);
      }
    }
  });
}

/** The number of items of a counted list, from the values of the parts before it (indexed by part). */
export function copListCount(list: CopList, values: (number | undefined)[]): number {
  let sum = 0;
  for (const m of list.count!.replace(/\s+/g, '').matchAll(/([+-]?)(@?)(\d+)/g)) {
    const v = m[2] ? values[Number(m[3])] : Number(m[3]);
    if (v === undefined) throw new Error(`COP list count ${list.count}: operand @${m[3]} has no value`);
    sum += m[1] === '-' ? -v : v;
  }
  if (sum < 0 || sum > COP_LIST_MAX) throw new Error(`COP list count ${list.count} gives ${sum} items`);
  return sum;
}

/** Whether an item of an `until` list whose first operand is `value` ends the list. */
export function copListEnds(list: CopList, value: number): boolean {
  return list.until!.some(c => (value & c.mask) === c.value);
}

/**
 * The operand types of one COP command written out, lists expanded, given the operands as numbers (`undefined` for a
 * label). Returns undefined when the values do not fit the parts.
 */
export function expandCopParts(parts: CopPart[], values: (number | undefined)[]): string[] | undefined {
  const out: string[] = [];
  const own: (number | undefined)[] = [];
  for (const [index, part] of parts.entries()) {
    if (typeof part === 'string') {
      if (out.length >= values.length) return undefined;
      own[index] = values[out.length];
      out.push(part);
      continue;
    }
    if (part.count !== undefined) {
      let n: number;
      try { n = copListCount(part, own); } catch { return undefined; }
      for (let i = 0; i < n; i++) out.push(...part.repeat);
    } else {
      for (let i = 0; ; i++) {
        if (i >= COP_LIST_MAX || out.length >= values.length) return undefined;
        const first = values[out.length];
        out.push(...part.repeat);
        if (first !== undefined && copListEnds(part, first)) break;
      }
    }
  }
  return out.length === values.length ? out : undefined;
}
