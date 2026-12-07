// Fails (exit 1) when a freshly cut index looks wrong, so the deploy that follows never runs.
// usage: node gate.mjs <index-dir> <build-meta.json> [previous-build-meta.json]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { fileName, layoutOf, shardId } from './layout.mjs';

const MAX_TOTAL_BYTES = 300e6;
const MAX_SHRINK = 0.15;
const SPOT_TITLES = ['dont stop me now', 'let it be', 'bohemian rhapsody', 'i will survive', 'thank you', 'hello'];

const [dir, metaFile, previousFile] = process.argv.slice(2);

function fail(message) {
  console.error(`GATE FAILED: ${message}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
if (manifest.v !== 2) {
  fail(`manifest version is ${manifest.v}`);
}
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
if (manifest.normalizer !== meta.normalizerVersion || manifest.titles !== meta.titles) {
  fail('the manifest does not match the build that was just made');
}

// Every file the manifest names exists, is what its hash says, and the directory holds nothing else.
const named = new Map();
for (let index = 0; index < manifest.shards; index += 1) {
  const hash = manifest.plain[index];
  if (hash) {
    named.set(`s/${index}`, hash);
  }
}
for (const [id, hash] of Object.entries(manifest.files)) {
  named.set(id, hash);
}
let total = fs.statSync(path.join(dir, 'manifest.json')).size;
const expected = new Set();
for (const [id, hash] of named) {
  const name = fileName(id, hash);
  expected.add(name);
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    fail(`missing ${name}`);
  }
  const bytes = fs.readFileSync(file);
  if (crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8) !== hash) {
    fail(`${name} does not match its hash`);
  }
  total += bytes.length;
}
for (const sub of ['s', 'h', 'g']) {
  for (const name of fs.readdirSync(path.join(dir, sub))) {
    if (!expected.has(`${sub}/${name}`)) {
      fail(`${sub}/${name} is not named by the manifest`);
    }
  }
}
if (total > MAX_TOTAL_BYTES) {
  fail(`the index is ${total} bytes`);
}

// A few titles everyone knows are where the layout says they are.
const layout = layoutOf(manifest);
for (const title of SPOT_TITLES) {
  const [first, second = '', third = ''] = title.split(' ');
  const id = shardId(layout, first, second, third);
  const hash = id.startsWith('s/') ? manifest.plain[Number(id.slice(2))] : manifest.files[id];
  if (!hash) {
    fail(`no shard for ${title}`);
  }
  const body = zlib.gunzipSync(fs.readFileSync(path.join(dir, fileName(id, hash)))).toString('utf8');
  if (!body.split('\n').some((line) => line.startsWith(`${title}\t`))) {
    fail(`spot title missing: ${title}`);
  }
}

if (previousFile && fs.existsSync(previousFile)) {
  const previous = JSON.parse(fs.readFileSync(previousFile, 'utf8'));
  if (meta.titles < (1 - MAX_SHRINK) * previous.titles) {
    fail(`titles dropped from ${previous.titles} to ${meta.titles}`);
  }
}
console.log(JSON.stringify({ ok: true, files: named.size, totalBytes: total, built: manifest.built, titles: manifest.titles }));
