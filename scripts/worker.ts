import { parentPort, workerData } from 'node:worker_threads';

import type { Share } from './dump.ts';
import { loadNormalizer } from './normalizer.ts';
import { cutShards } from './shards.ts';
import { foldTitles, keyTitles, type KeyTask } from './titles.ts';

export type Task =
  | ({ step: 'key'; app: string } & KeyTask)
  | { step: 'fold'; out: string; share: Share }
  | { step: 'cut'; agg: string; site: string; share: Share };

async function run(task: Task): Promise<unknown> {
  switch (task.step) {
    case 'key':
      return keyTitles(task, await loadNormalizer(task.app));
    case 'fold':
      return foldTitles(task.out, task.share);
    case 'cut':
      return cutShards(task.agg, task.site, task.share);
  }
}

parentPort?.postMessage(await run(workerData));
