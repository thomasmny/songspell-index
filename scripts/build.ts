import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

import { openDump, type Share } from './dump.ts';
import { log } from './log.ts';
import { writeManifest } from './manifest.ts';
import { loadNormalizer } from './normalizer.ts';
import { countRedirects } from './redirects.ts';
import { PLAIN_SHARDS, type CutResult } from './shards.ts';
import { mergeTitles, type KeyResult } from './titles.ts';
import type { Task } from './worker.ts';

const USAGE = 'usage: node scripts/build.ts <dump> <app> [--out out] [--site site] [--workers 4] [--sample rows]';
const HEAP_MB = 8000;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: 'out' },
    site: { type: 'string', default: 'site' },
    workers: { type: 'string', default: '4' },
    sample: { type: 'string' },
  },
});
const [dumpPath, app] = positionals;
const { out, site } = values;
const workers = Number(values.workers);
const sample = values.sample === undefined ? Infinity : Number(values.sample);

if (positionals.length !== 2 || !(sample > 0)) {
  stop(USAGE);
}
// Every plain shard has to be cut by a single worker.
if (!Number.isInteger(workers) || workers < 1 || PLAIN_SHARDS % workers !== 0) {
  stop(`--workers must divide ${PLAIN_SHARDS}`);
}

const dump = openDump(dumpPath);
fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(site, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(site, { recursive: true });
const normalizer = await loadNormalizer(app);

log('counting redirects');
const redirects = await countRedirects(dump, sample);
log(redirects.size, 'recordings have redirects');

const readers = dump.kind === 'archive' || sample !== Infinity ? 1 : workers;
log('keying titles with', readers, 'readers');
const keyed = await inWorkers<KeyResult>(readers, (share) => ({
  step: 'key',
  app,
  dump,
  out,
  share,
  limit: sample,
  redirects,
}));

log('folding titles');
await inWorkers(workers, (share) => ({ step: 'fold', out, share }));
const meta = mergeTitles(out, keyed, normalizer.NORMALIZER_VERSION);
fs.writeFileSync(path.join(site, 'build-meta.json'), JSON.stringify(meta, null, 1));

log('cutting', meta.titles, 'titles into shards');
const agg = path.join(out, 'agg.tsv');
const cuts = await inWorkers<CutResult>(workers, (share) => ({ step: 'cut', agg, site, share }));
console.log(JSON.stringify(writeManifest(site, cuts, meta)));

function stop(message: string): never {
  console.error(message);
  process.exit(2);
}

function inWorkers<T>(count: number, taskFor: (share: Share) => Task): Promise<T[]> {
  return Promise.all(Array.from({ length: count }, (_, worker) => inWorker<T>(taskFor({ worker, workers: count }))));
}

function inWorker<T>(task: Task): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: task,
      resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => code !== 0 && reject(new Error(`${task.step} worker exited with ${code}`)));
  });
}
