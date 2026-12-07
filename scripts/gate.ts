import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { fileName, hashOf, layoutOf, shardId } from './layout.ts';
import { FORMAT_VERSION, type Manifest } from './manifest.ts';
import type { BuildMeta } from './titles.ts';

const MAX_TOTAL_BYTES = 300e6;
const MAX_SHRINK = 0.15;
const SPOT_TITLES = ['dont stop me now', 'let it be', 'bohemian rhapsody', 'i will survive', 'thank you', 'hello'];

const [site, previousMetaFile] = process.argv.slice(2);
if (site === undefined) {
  console.error('usage: node scripts/gate.ts <site> [previous-build-meta.json]');
  process.exit(2);
}
const manifest: Manifest = readJson(path.join(site, 'manifest.json'));
const meta: BuildMeta = readJson(path.join(site, 'build-meta.json'));

if (manifest.v !== FORMAT_VERSION) {
  fail(`manifest version is ${manifest.v}`);
}
if (manifest.normalizer !== meta.normalizerVersion || manifest.titles !== meta.titles) {
  fail('the manifest does not match the build that was just made');
}
const named = namedFiles();
const totalBytes = checkFiles(named);
checkSpotTitles();
if (previousMetaFile !== undefined && fs.existsSync(previousMetaFile)) {
  checkShrink(readJson(previousMetaFile));
}
console.log(
  JSON.stringify({ ok: true, files: named.size, totalBytes, built: manifest.built, titles: manifest.titles }),
);

function readJson(file: string) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fail(message: string): never {
  console.error(`GATE FAILED: ${message}`);
  process.exit(1);
}

function namedFiles(): Map<string, string> {
  const files = new Map<string, string>();
  manifest.plain.forEach((hash, index) => {
    if (hash) {
      files.set(fileName(`s/${index}`, hash), hash);
    }
  });
  for (const [id, hash] of Object.entries(manifest.files)) {
    files.set(fileName(id, hash), hash);
  }
  return files;
}

function checkFiles(named: Map<string, string>): number {
  let total = fs.statSync(path.join(site, 'manifest.json')).size;
  for (const [name, hash] of named) {
    const file = path.join(site, name);
    if (!fs.existsSync(file)) {
      fail(`missing ${name}`);
    }
    const bytes = fs.readFileSync(file);
    if (hashOf(bytes) !== hash) {
      fail(`${name} does not match its hash`);
    }
    total += bytes.length;
  }
  for (const directory of ['s', 'h', 'g']) {
    const folder = path.join(site, directory);
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      if (!named.has(`${directory}/${name}`)) {
        fail(`${directory}/${name} is not named by the manifest`);
      }
    }
  }
  if (total > MAX_TOTAL_BYTES) {
    fail(`the index is ${total} bytes`);
  }
  return total;
}

function checkSpotTitles(): void {
  const layout = layoutOf(manifest);
  for (const title of SPOT_TITLES) {
    const [w1, w2, w3] = title.split(' ');
    const id = shardId(layout, w1, w2, w3);
    const hash = id.startsWith('s/') ? manifest.plain[Number(id.slice(2))] : manifest.files[id];
    if (!hash) {
      fail(`no shard for ${title}`);
    }
    const body = zlib.gunzipSync(fs.readFileSync(path.join(site, fileName(id, hash)))).toString('utf8');
    if (!body.split('\n').some((line) => line.startsWith(`${title}\t`))) {
      fail(`spot title missing: ${title}`);
    }
  }
}

function checkShrink(previous: BuildMeta): void {
  if (meta.titles < (1 - MAX_SHRINK) * previous.titles) {
    fail(`titles dropped from ${previous.titles} to ${meta.titles}`);
  }
}
