// Cuts agg.tsv into gzip shards.
// usage: node shard.mjs <agg.tsv> <out-dir> <shards> <min-popularity> [target-kb=24] [ratio=0.4]
// Lines of agg.tsv are: key, popularity, recordings, artist, title. A shard line is: key, popularity class, artist.
// PART_I / PART_K cut only the first words with fnv(word) % PART_K == PART_I, so several processes can cut one index
// before shard-finish.mjs joins their results.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';

import { fileName, fnv } from './layout.mjs';

const [aggFile, outDir, shardsArg, minPopArg, targetArg = '24', ratioArg = '0.4'] = process.argv.slice(2);
const shards = Number(shardsArg);
const minPopularity = Number(minPopArg);
const target = Number(targetArg) * 1024;
const ratio = Number(ratioArg);
const partIndex = Number(process.env.PART_I ?? 0);
const partCount = Number(process.env.PART_K ?? 1);
// A pair of first words holding more than this many compressed bytes is cut again by the third word.
const HOT_PAIR = 3 * target;

/** 0 to 9: the base-2 logarithm of how many recordings carry the title, so one digit says how well known it is. */
function popularityClass(popularity) {
  return Math.min(9, Math.floor(Math.log2(popularity)));
}

function lineOf(entry) {
  return `${entry.key}\t${popularityClass(entry.popularity)}\t${entry.artist}`;
}

/** At most 60 characters, cut at a word, without quotes: the app puts the artist inside a quoted search filter. */
function shortArtist(artist) {
  const plain = artist.replaceAll('"', '');
  if (plain.length <= 60) {
    return plain;
  }
  const cut = plain.slice(0, 60);
  return plain[60] === ' ' ? cut : cut.slice(0, Math.max(1, cut.lastIndexOf(' ')));
}

const byFirst = new Map();
let kept = 0;
let total = 0;
for await (const line of readline.createInterface({ input: fs.createReadStream(aggFile, { highWaterMark: 1 << 22 }), crlfDelay: Infinity })) {
  if (line === '') {
    continue;
  }
  total += 1;
  const tab = line.indexOf('\t');
  const space = line.indexOf(' ');
  const first = space >= 0 && space < tab ? line.slice(0, space) : line.slice(0, tab);
  if (partCount > 1 && fnv(first) % partCount !== partIndex) {
    continue;
  }
  const [key, popularity, , artist] = line.split('\t');
  if (Number(popularity) < minPopularity) {
    continue;
  }
  const entries = byFirst.get(first) ?? [];
  entries.push({ key, popularity: Number(popularity), artist: shortArtist(artist) });
  byFirst.set(first, entries);
  kept += 1;
}

const bySecond = {};
const byThird = {};
const pieces = new Map();
function put(id, entry) {
  const piece = pieces.get(id) ?? [];
  piece.push(entry);
  pieces.set(id, piece);
}
function words(entry) {
  return entry.key.split(' ');
}
function rawSize(entries) {
  return entries.reduce((sum, entry) => sum + lineOf(entry).length + 1, 0);
}

for (const [first, entries] of byFirst) {
  const needed = (size) => Math.ceil((size * ratio) / target);
  if (needed(rawSize(entries)) <= 1) {
    for (const entry of entries) {
      put(`s/${fnv(first) % shards}`, entry);
    }
    continue;
  }
  const lone = entries.filter((entry) => words(entry).length === 1);
  const byPair = new Map();
  for (const entry of entries) {
    const [, second = ''] = words(entry);
    if (second !== '') {
      byPair.set(second, [...(byPair.get(second) ?? []), entry]);
    }
  }
  const hot = [...byPair].filter(([, pair]) => rawSize(pair) * ratio > HOT_PAIR).map(([second]) => second);
  const hotSet = new Set(hot);
  const rest = entries.filter((entry) => words(entry).length === 1 || !hotSet.has(words(entry)[1]));
  const pieceCount = Math.max(2, needed(rawSize(rest)));
  bySecond[first] = pieceCount;
  for (const entry of rest) {
    if (words(entry).length === 1) {
      for (let piece = 0; piece < pieceCount; piece += 1) {
        put(`h/${fnv(first).toString(36)}-${piece}`, entry);
      }
    } else {
      put(`h/${fnv(first).toString(36)}-${fnv(words(entry)[1]) % pieceCount}`, entry);
    }
  }
  for (const second of hot) {
    const pair = `${first} ${second}`;
    const inPair = byPair.get(second);
    const short = inPair.filter((entry) => words(entry).length === 2);
    const pairPieces = Math.max(2, needed(rawSize(inPair) + rawSize(lone)));
    byThird[pair] = pairPieces;
    for (const entry of [...lone, ...short]) {
      for (let piece = 0; piece < pairPieces; piece += 1) {
        put(`g/${fnv(pair).toString(36)}-${piece}`, entry);
      }
    }
    for (const entry of inPair.filter((candidate) => words(candidate).length > 2)) {
      put(`g/${fnv(pair).toString(36)}-${fnv(words(entry)[2]) % pairPieces}`, entry);
    }
  }
}

if (partCount === 1) {
  fs.rmSync(outDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });
const hashes = [];
const sizes = [];
let rawBytes = 0;
for (const [id, entries] of pieces) {
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const body = Buffer.from(entries.map(lineOf).join('\n'), 'utf8');
  const packed = zlib.gzipSync(body, { level: 9 });
  const hash = crypto.createHash('sha256').update(packed).digest('hex').slice(0, 8);
  hashes.push([id, hash]);
  fs.mkdirSync(path.dirname(path.join(outDir, id)), { recursive: true });
  fs.writeFileSync(path.join(outDir, fileName(id, hash)), packed);
  sizes.push({ id, bytes: packed.length, titles: entries.length });
  rawBytes += body.length;
}
fs.writeFileSync(
  path.join(outDir, `part-${partIndex}.json`),
  JSON.stringify({ hashes, bySecond, byThird, sizes, kept, total, rawBytes }),
);
console.log(`part ${partIndex} done, ${sizes.length} shards`);
