import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import type { Share } from './dump.ts';
import { fileName, fnv, hashOf, pieceId, shardId, type Layout } from './layout.ts';
import { linesOf } from './lines.ts';

export const PLAIN_SHARDS = 8000;
export const MIN_POPULARITY = 1;

const TARGET_BYTES = 24 * 1024;
// Roughly how much gzip shrinks a shard. It turns the raw size of a group of titles into the number of pieces it needs.
const GZIP_RATIO = 0.4;
// A pair of first words with more compressed bytes than this is cut again by the third word.
const HOT_PAIR_BYTES = 3 * TARGET_BYTES;
const MAX_ARTIST_LENGTH = 60;

export type Title = { key: string; popularity: number; artist: string };

export type ShardSize = { id: string; bytes: number; titles: number };

export type CutResult = {
  hashes: Map<string, string>;
  bySecond: Map<string, number>;
  byThird: Map<string, number>;
  sizes: ShardSize[];
  kept: number;
  rawBytes: number;
};

type Pieces = Map<string, Title[]>;

export async function cutShards(agg: string, site: string, share: Share): Promise<CutResult> {
  const layout: Layout = { shards: PLAIN_SHARDS, bySecond: new Map(), byThird: new Map() };
  const pieces: Pieces = new Map();
  const byFirst = await readTitles(agg, share);
  for (const [first, titles] of byFirst) {
    cut(layout, pieces, first, titles);
  }
  const written = writeShards(site, pieces);
  const kept = [...byFirst.values()].reduce((sum, titles) => sum + titles.length, 0);
  return { ...written, bySecond: layout.bySecond, byThird: layout.byThird, kept };
}

// 0 to 9: the base-2 logarithm of how many recordings carry the title, so one digit says how well known it is.
function popularityClass(popularity: number): number {
  return Math.min(9, Math.floor(Math.log2(popularity)));
}

function lineOf(title: Title): string {
  return `${title.key}\t${popularityClass(title.popularity)}\t${title.artist}`;
}

// No quotes: the app puts the artist inside a quoted search filter.
function shortArtist(artist: string): string {
  const plain = artist.replaceAll('"', '');
  if (plain.length <= MAX_ARTIST_LENGTH) {
    return plain;
  }
  const cut = plain.slice(0, MAX_ARTIST_LENGTH);
  return plain[MAX_ARTIST_LENGTH] === ' ' ? cut : cut.slice(0, Math.max(1, cut.lastIndexOf(' ')));
}

function wordsOf(title: Title): string[] {
  return title.key.split(' ');
}

function rawSize(titles: Title[]): number {
  return titles.reduce((sum, title) => sum + lineOf(title).length + 1, 0);
}

function piecesFor(titles: Title[]): number {
  return Math.ceil((rawSize(titles) * GZIP_RATIO) / TARGET_BYTES);
}

async function readTitles(agg: string, { worker, workers }: Share): Promise<Map<string, Title[]>> {
  const groups = new Map<string, Title[]>();
  const input = fs.createReadStream(agg, { highWaterMark: 1 << 22 });
  for await (const line of linesOf(input)) {
    if (line === '') {
      continue;
    }
    const tab = line.indexOf('\t');
    const space = line.indexOf(' ');
    const first = space >= 0 && space < tab ? line.slice(0, space) : line.slice(0, tab);
    if (workers > 1 && fnv(first) % workers !== worker) {
      continue;
    }
    const [key, popularity, , artist] = line.split('\t');
    if (Number(popularity) < MIN_POPULARITY) {
      continue;
    }
    const titles = groups.get(first) ?? [];
    titles.push({ key, popularity: Number(popularity), artist: shortArtist(artist) });
    groups.set(first, titles);
  }
  return groups;
}

function put(pieces: Pieces, id: string, title: Title): void {
  const piece = pieces.get(id) ?? [];
  piece.push(title);
  pieces.set(id, piece);
}

function putInEveryPiece(pieces: Pieces, directory: 'h' | 'g', words: string, count: number, title: Title): void {
  for (let piece = 0; piece < count; piece += 1) {
    put(pieces, pieceId(directory, words, piece), title);
  }
}

// A title shorter than the word that cuts its shard goes into every piece, so one shard answers every phrase that
// starts at a given word.
function cut(layout: Layout, pieces: Pieces, first: string, titles: Title[]): void {
  if (piecesFor(titles) <= 1) {
    for (const title of titles) {
      put(pieces, shardId(layout, first), title);
    }
    return;
  }
  const lone = titles.filter((title) => wordsOf(title).length === 1);
  const bySecondWord = new Map<string, Title[]>();
  for (const title of titles) {
    const [, second = ''] = wordsOf(title);
    if (second !== '') {
      const group = bySecondWord.get(second) ?? [];
      group.push(title);
      bySecondWord.set(second, group);
    }
  }
  const hot = new Set(
    [...bySecondWord].filter(([, group]) => rawSize(group) * GZIP_RATIO > HOT_PAIR_BYTES).map(([second]) => second),
  );

  const rest = titles.filter((title) => wordsOf(title).length === 1 || !hot.has(wordsOf(title)[1]));
  const restPieces = Math.max(2, piecesFor(rest));
  layout.bySecond.set(first, restPieces);
  for (const title of rest) {
    const words = wordsOf(title);
    if (words.length === 1) {
      putInEveryPiece(pieces, 'h', first, restPieces, title);
    } else {
      put(pieces, shardId(layout, words[0], words[1], words[2]), title);
    }
  }

  for (const second of hot) {
    const pair = `${first} ${second}`;
    const group = bySecondWord.get(second) ?? [];
    const pairPieces = Math.max(2, piecesFor([...group, ...lone]));
    layout.byThird.set(pair, pairPieces);
    for (const title of [...lone, ...group.filter((candidate) => wordsOf(candidate).length === 2)]) {
      putInEveryPiece(pieces, 'g', pair, pairPieces, title);
    }
    for (const title of group.filter((candidate) => wordsOf(candidate).length > 2)) {
      const words = wordsOf(title);
      put(pieces, shardId(layout, words[0], words[1], words[2]), title);
    }
  }
}

function writeShards(site: string, pieces: Pieces): Pick<CutResult, 'hashes' | 'sizes' | 'rawBytes'> {
  const hashes = new Map<string, string>();
  const sizes: ShardSize[] = [];
  let rawBytes = 0;
  for (const [id, titles] of pieces) {
    titles.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const body = Buffer.from(titles.map(lineOf).join('\n'), 'utf8');
    const packed = zlib.gzipSync(body, { level: 9 });
    const hash = hashOf(packed);
    fs.mkdirSync(path.join(site, path.dirname(id)), { recursive: true });
    fs.writeFileSync(path.join(site, fileName(id, hash)), packed);
    hashes.set(id, hash);
    sizes.push({ id, bytes: packed.length, titles: titles.length });
    rawBytes += body.length;
  }
  return { hashes, sizes, rawBytes };
}
