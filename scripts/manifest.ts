import fs from 'node:fs';
import path from 'node:path';

import type { LayoutFields } from './layout.ts';
import { MIN_POPULARITY, PLAIN_SHARDS, type CutResult } from './shards.ts';
import type { BuildMeta } from './titles.ts';

// Bump in step with the app, which refuses a manifest of any other version.
export const FORMAT_VERSION = 2;

export type Manifest = LayoutFields & {
  v: number;
  built: string;
  normalizer: number;
  titles: number;
  plain: string[];
  files: Record<string, string>;
};

export type Summary = {
  shards: number;
  titlesKept: number;
  minPopularity: number;
  splitBySecond: number;
  splitByThird: number;
  totalBytes: number;
  rawBytes: number;
  p50: number;
  p90: number;
  p99: number;
  max: number;
};

export function writeManifest(site: string, cuts: CutResult[], meta: BuildMeta): Summary {
  const hashes = new Map(cuts.flatMap((cut) => [...cut.hashes]));
  const bySecond = new Map(cuts.flatMap((cut) => [...cut.bySecond]));
  const byThird = new Map(cuts.flatMap((cut) => [...cut.byThird]));
  const manifest: Manifest = {
    v: FORMAT_VERSION,
    built: new Date().toISOString().slice(0, 10),
    normalizer: meta.normalizerVersion,
    titles: meta.titles,
    shards: PLAIN_SHARDS,
    bySecond: Object.fromEntries(bySecond),
    byThird: Object.fromEntries(byThird),
    plain: Array.from({ length: PLAIN_SHARDS }, (_, index) => hashes.get(`s/${index}`) ?? ''),
    files: Object.fromEntries([...hashes].filter(([id]) => !id.startsWith('s/'))),
  };
  fs.writeFileSync(path.join(site, 'manifest.json'), JSON.stringify(manifest));

  const sizes = cuts.flatMap((cut) => cut.sizes).sort((a, b) => a.bytes - b.bytes);
  const percentile = (share: number) => sizes[Math.min(sizes.length - 1, Math.floor(share * sizes.length))].bytes;
  const summary: Summary = {
    shards: sizes.length,
    titlesKept: cuts.reduce((sum, cut) => sum + cut.kept, 0),
    minPopularity: MIN_POPULARITY,
    splitBySecond: bySecond.size,
    splitByThird: byThird.size,
    totalBytes: sizes.reduce((sum, size) => sum + size.bytes, 0),
    rawBytes: cuts.reduce((sum, cut) => sum + cut.rawBytes, 0),
    p50: percentile(0.5),
    p90: percentile(0.9),
    p99: percentile(0.99),
    max: sizes[sizes.length - 1].bytes,
  };
  fs.writeFileSync(path.join(site, 'summary.json'), JSON.stringify(summary, null, 1));
  return summary;
}
