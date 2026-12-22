import { ICompressionProvider } from '../types/compression';
import { QuintetLZ } from './QuintetLZ';
import { WordRLE } from './WordRLE';

export * from './QuintetLZ';
export * from './WordRLE';

export const CompressionAlgorithms = {
    'QuintetLZ': () => new QuintetLZ(),
    'WordRLE': () => new WordRLE(),
} as Record<string, () => ICompressionProvider>;

/**
 * The provider of a file: its own algorithm (files.json or fileTypes.json `compression`), or else the ROM's default.
 */
export function resolveCompression(name: string | undefined, fallback?: ICompressionProvider): ICompressionProvider | undefined {
    if (!name) return fallback;
    const create = CompressionAlgorithms[name];
    if (!create) throw new Error(`Unknown compression: ${name} (known: ${Object.keys(CompressionAlgorithms).join(', ')})`);
    return create();
}
