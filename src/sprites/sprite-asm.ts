/**
 * Sprite maps between assembly (`.sprite.asm`, `spriteset_*.asm`) and the bytes they stand for.
 *
 * A sprite map is data with three layers: a list of pointers to animations, the animations (frames of a duration and a
 * pointer to a group, closed by $FFFF) and the groups (12 bytes, the number of parts, 7 bytes per part). Names, notes
 * and spacing of the assembly are not part of it, so two extracts of one ROM give the same bytes whatever they look like.
 */

/** Where the game loads a sprite map: what its pointers count from. The bytes here always use this one. */
const BASE = 0x4000;
const END = 0xFFFF;
const HEADER = 12;
const RULE = '---------------------------------------------';

/** What an author can add to the bytes */
export interface SpriteAsmText {
    /** Comment lines at the top */
    notes?: string[];
    /** The `?BANK` line, for a map that stands in a bank and is not loaded as a file */
    bank?: string;
    /** Labels by offset. Without one, a part is called by its offset. */
    names?: Record<number, string>;
}

/** Labels made from an address say nothing, and are made again */
const MADE_NAME = /^(?:sprite_set_list|\w*sprite_(?:set|group))_[0-9A-Fa-f]{6}$/;

/** The bytes of a sprite map. Throws on anything that is not plain sprite data, with the line. */
export const spriteAsmToBytes = (text: string): Uint8Array => readSpriteAsm(text).bytes;

/** The bytes of a sprite map, what its author added, and how many comments stand between the data */
export function readSpriteAsm(text: string): SpriteAsmText & { bytes: Uint8Array; comments: number } {
    const notes: string[] = [];
    let bank: string | undefined, comments = 0, atTop = true;
    const bytes: number[] = [], labels = new Map<string, number>(), pointers: { at: number; label: string; line: number }[] = [];
    let inSet = false;
    text.split(/\r?\n/).forEach((raw, index) => {
        const fail = (why: string): never => { throw new Error(`line ${index + 1}: ${why}`); };
        let line = raw.replace(/;.*$/, '').trim();
        if (atTop && raw.startsWith(';')) { notes.push(raw); return; }
        atTop = false;
        if (/;(?!\s*(?:[0-9A-Fa-f]{2,4})?\s*$)/.test(raw)) comments++;   // not an index like `;0A`
        const inBank = /^\?BANK\s+([0-9A-Fa-f]{2})$/.exec(line);
        if (inBank && !bank && !bytes.length) { bank = inBank[1]; return; }
        if (!line || /^-+$/.test(line) || /^\]\s*>$/.test(line)) return;
        const label = /^([A-Za-z_]\w*)\s*\[$/.exec(line);
        if (label) {
            if (labels.has(label[1])) fail(`there are two '${label[1]}'`);
            labels.set(label[1], bytes.length);
            return;
        }
        if (line === ']') {
            if (inSet) bytes.push(END & 0xFF, END >> 8);
            inSet = false;
            return;
        }
        if (/^sprite[-_]end\s*<\s*>$/.test(line)) {
            bytes.push(END & 0xFF, END >> 8);
            inSet = false;
            return;
        }
        const record = /^sprite[-_](set|group|part)\s*<(.*)$/.exec(line);
        if (record) {
            if (record[1] === 'set') inSet = true;
            line = record[2].replace(/[>[]\s*$/, '');
        }
        for (const value of line.split(',').map(v => v.trim()).filter(Boolean)) {
            const byte = /^#([0-9A-Fa-f]{2})$/.exec(value), word = /^#\$([0-9A-Fa-f]{4})$/.exec(value), pointer = /^&([A-Za-z_]\w*)$/.exec(value);
            if (byte) bytes.push(parseInt(byte[1], 16));
            else if (word) bytes.push(parseInt(word[1], 16) & 0xFF, parseInt(word[1], 16) >> 8);
            else if (pointer) { pointers.push({ at: bytes.length, label: pointer[1], line: index + 1 }); bytes.push(0, 0); }
            else fail(`'${value}' is not sprite data`);
        }
    });
    for (const { at, label, line } of pointers) {
        const target = labels.get(label);
        if (target === undefined) throw new Error(`line ${line}: there is no '${label}' in the file`);
        bytes[at] = (target + BASE) & 0xFF;
        bytes[at + 1] = (target + BASE) >> 8;
    }
    const names = Object.fromEntries([...labels].filter(([label]) => !MADE_NAME.test(label)).map(([label, at]) => [at, label]));
    return {
        bytes: Uint8Array.from(bytes), comments,
        ...(notes.length ? { notes } : {}), ...(bank ? { bank } : {}), ...(Object.keys(names).length ? { names } : {}),
    };
}

const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, '0');

/** Writes a sprite map as assembly. Throws if the bytes are no complete sprite map. */
export function spriteBytesToAsm(data: Uint8Array, { notes = [], bank, names = {} }: SpriteAsmText = {}): string {
    const word = (at: number) => {
        if (at + 2 > data.length) throw new Error(`the sprite map ends inside a value at ${hex(at, 6)}`);
        return data[at] | data[at + 1] << 8;
    };
    const target = (at: number) => word(at) - BASE;

    // The list ends where the first thing it points to begins
    const list: number[] = [], groups = new Set<number>();
    for (let at = 0, end = data.length; at < end; at += 2) { list.push(target(at)); end = Math.min(end, target(at)); }

    // Animations stand between the list and the first group
    let at = list.length * 2;
    const sets: { at: number; frames: [number, number][] }[] = [];
    while (at < data.length && !groups.has(at)) {
        const start = at, frames: [number, number][] = [];
        for (; word(at) !== END; at += 4) { frames.push([word(at), target(at + 2)]); groups.add(target(at + 2)); }
        sets.push({ at: start, frames });
        at += 2;
    }
    // Labels are known in all files of a bank: the name of the map keeps them apart
    const prefix = names[0] ? `${names[0]}_` : '';
    const name = (to: number) => names[to] ?? `${prefix}sprite_${groups.has(to) ? 'group' : 'set'}_${hex(to, 6)}`;
    const parts: { name: string; lines: string[] }[] = [{ name: names[0] ?? 'sprite_set_list_000000', lines: list.map((to, i) => `  &${name(to)}   ;${hex(i, 2)}`) }];
    for (const set of sets) parts.push({ name: name(set.at), lines: set.frames.map(([time, to], i) => `  sprite-set < #$${hex(time, 4)}, &${name(to)} >   ;${hex(i, 2)}`) });

    const values = (from: number, length: number) => Array.from(data.subarray(from, from + length), b => `#${hex(b, 2)}`).join(', ');
    while (at < data.length) {
        const start = at, count = data[at + HEADER], lines = [`  sprite-group < ${values(at, HEADER + 1)}, [`];
        at += HEADER + 1;
        for (let i = 0; i < count; i++, at += 7) lines.push(`    sprite-part < ${values(at, 5)}, #$${hex(word(at + 5), 4)} >   ;${hex(i, 2)}`);
        groups.add(start);
        parts.push({ name: name(start), lines: [...lines, '  ] >'] });
    }
    return [...notes, ...(notes.length ? [''] : []), ...(bank ? [`?BANK ${bank}`, ''] : []), RULE, '', ...parts.flatMap(part => [`${part.name} [`, ...part.lines, ']', ''])].join('\n');
}
