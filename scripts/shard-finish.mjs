// Joins the results of the shard.mjs processes: writes manifest.json and summary.json, and removes the part files.
// usage: node shard-finish.mjs <out-dir> <shards> <min-popularity> <parts> <build-meta.json>
import fs from 'node:fs';
import path from 'node:path';

const [dir, shardsArg, minPopularity, partsArg, metaFile] = process.argv.slice(2);
const shards = Number(shardsArg);
const parts = Number(partsArg);
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));

const hashes = new Map();
const bySecond = {};
const byThird = {};
let sizes = [];
let kept = 0;
let rawBytes = 0;
for (let part = 0; part < parts; part += 1) {
  const file = path.join(dir, `part-${part}.json`);
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [id, hash] of result.hashes) {
    hashes.set(id, hash);
  }
  Object.assign(bySecond, result.bySecond);
  Object.assign(byThird, result.byThird);
  sizes = sizes.concat(result.sizes);
  kept += result.kept;
  rawBytes += result.rawBytes;
  fs.unlinkSync(file);
}

const manifest = {
  v: 2,
  built: new Date().toISOString().slice(0, 10),
  normalizer: meta.normalizerVersion,
  titles: meta.titles,
  shards,
  bySecond,
  byThird,
  plain: Array.from({ length: shards }, (_, index) => hashes.get(`s/${index}`) ?? ''),
  files: Object.fromEntries([...hashes].filter(([id]) => !id.startsWith('s/'))),
};
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));

const bytes = sizes.reduce((sum, size) => sum + size.bytes, 0);
sizes.sort((a, b) => a.bytes - b.bytes);
const at = (share) => sizes[Math.min(sizes.length - 1, Math.floor(share * sizes.length))].bytes;
const summary = {
  shards: sizes.length,
  titlesKept: kept,
  minPopularity: Number(minPopularity),
  splitBySecond: Object.keys(bySecond).length,
  splitByThird: Object.keys(byThird).length,
  totalBytes: bytes,
  rawBytes,
  p50: at(0.5),
  p90: at(0.9),
  p99: at(0.99),
  max: sizes.at(-1).bytes,
};
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
