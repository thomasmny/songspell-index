import crypto from 'node:crypto';

// The app has the same rules in src/match/title-index.ts. Both sides test against layout-fixture.json, so a change
// here that the app does not follow fails a test.

export type Layout = {
  shards: number;
  bySecond: Map<string, number>;
  byThird: Map<string, number>;
};

export type LayoutFields = {
  shards: number;
  bySecond: Record<string, number>;
  byThird: Record<string, number>;
};

// FNV-1a over UTF-16 code units, as an unsigned 32-bit number.
export function fnv(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function pieceId(directory: 'h' | 'g', words: string, piece: number): string {
  return `${directory}/${fnv(words).toString(36)}-${piece}`;
}

export function shardId(layout: Layout, w1: string, w2 = '', w3 = ''): string {
  const pieces = layout.bySecond.get(w1);
  if (pieces === undefined) {
    return `s/${fnv(w1) % layout.shards}`;
  }
  const pair = `${w1} ${w2}`;
  const pairPieces = w2 === '' ? undefined : layout.byThird.get(pair);
  if (pairPieces !== undefined) {
    return pieceId('g', pair, fnv(w3) % pairPieces);
  }
  return pieceId('h', w1, fnv(w2) % pieces);
}

// Maps, not objects: "constructor" is a word, and a plain object answers to it.
export function layoutOf(manifest: LayoutFields): Layout {
  return {
    shards: manifest.shards,
    bySecond: new Map(Object.entries(manifest.bySecond)),
    byThird: new Map(Object.entries(manifest.byThird)),
  };
}

export function hashOf(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

// Not ".gz": a server may send a .gz file as already unpacked content, and then readers see other bytes.
export function fileName(id: string, hash: string): string {
  return `${id}.${hash}.bin`;
}
