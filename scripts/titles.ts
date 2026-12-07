import fs from 'node:fs';
import path from 'node:path';

import { csvLines, RECORDINGS_CSV, splitCsvLine, type Dump, type Share } from './dump.ts';
import { fnv } from './layout.ts';
import { log } from './log.ts';
import type { Normalizer } from './normalizer.ts';
import { recordingKey, type RedirectCounts } from './redirects.ts';

const PARTITIONS = 64;
const MAX_WORDS = 5;
const COLUMNS = { count: 10, artist: 3, recording: 6, title: 7, score: 9 };

export type KeyTask = {
  dump: Dump;
  out: string;
  share: Share;
  limit: number;
  redirects: RedirectCounts;
};

export type KeyStats = {
  rows: number;
  kept: number;
  byWords: number[];
  empty: number;
  tooLong: number;
  bad: number;
};

export type KeyResult = { stats: KeyStats; scoreSample: number[] };

export type BuildMeta = {
  normalizerVersion: number;
  rows: number;
  kept: number;
  empty: number;
  tooLong: number;
  bad: number;
  byWords: number[];
  titles: number;
  scoreQuantiles: number[];
};

type Recording = {
  popularity: number;
  score: number;
  variousArtists: boolean;
  artist: string;
  title: string;
};

type FoldedTitle = { popularity: number; recordings: number; best: Recording };

function partFile(out: string, reader: number, partition: number): string {
  return path.join(out, 'parts', `w${reader}-p${partition}.tsv`);
}

function foldedFile(out: string, partition: number): string {
  return path.join(out, `agg-${partition}.tsv`);
}

function withoutTabs(text: string): string {
  return text.replace(/[\t\n]/g, ' ');
}

export async function keyTitles(task: KeyTask, { titleKeys }: Normalizer): Promise<KeyResult> {
  const { dump, out, share, limit, redirects } = task;
  fs.mkdirSync(path.join(out, 'parts'), { recursive: true });
  const partitions = Array.from({ length: PARTITIONS }, (_, partition) =>
    fs.createWriteStream(partFile(out, share.worker, partition), { highWaterMark: 1 << 20 }),
  );
  const stats: KeyStats = { rows: 0, kept: 0, byWords: [0, 0, 0, 0, 0, 0], empty: 0, tooLong: 0, bad: 0 };
  const scoreSample: number[] = [];
  for await (const line of csvLines(dump, RECORDINGS_CSV, share, limit)) {
    stats.rows += 1;
    if (stats.rows % 1_000_000 === 0) {
      log('reader', share.worker, 'keyed', stats.rows, 'rows');
    }
    const row = splitCsvLine(line);
    if (row.length !== COLUMNS.count) {
      stats.bad += 1;
      continue;
    }
    const title = row[COLUMNS.title];
    const score = Number(row[COLUMNS.score]);
    if (stats.rows % 997 === 0) {
      scoreSample.push(score);
    }
    const popularity = 1 + (redirects.get(recordingKey(row[COLUMNS.recording])) ?? 0);
    const rest = `\t${popularity}\t${score}\t${withoutTabs(row[COLUMNS.artist])}\t${withoutTabs(title)}\n`;
    // "Hello (feat. X)" and "Hello - Live" are listed only under the keys of their core, "hello".
    const keys = titleKeys(title);
    let kept = false;
    for (const key of keys.decorated.length > 0 ? keys.decorated : keys.exact) {
      if (key === '') {
        continue;
      }
      const words = key.split(' ').length;
      if (words > MAX_WORDS) {
        stats.tooLong += 1;
        continue;
      }
      kept = true;
      stats.kept += 1;
      stats.byWords[words] += 1;
      partitions[fnv(key) % PARTITIONS].write(key + rest);
    }
    if (!kept) {
      stats.empty += 1;
    }
  }
  await Promise.all(partitions.map((partition) => new Promise((resolve) => partition.end(resolve))));
  return { stats, scoreSample };
}

// A lower score is a better release.
function outranks(row: Recording, best: Recording): boolean {
  if (row.variousArtists !== best.variousArtists) {
    return best.variousArtists;
  }
  if (row.popularity !== best.popularity) {
    return row.popularity > best.popularity;
  }
  return row.score < best.score;
}

function recordingOf(popularity: string, score: string, artist: string, title: string): Recording {
  return {
    popularity: Number(popularity),
    score: Number(score),
    variousArtists: artist === 'Various Artists',
    artist,
    title,
  };
}

export function foldTitles(out: string, share: Share): void {
  for (let partition = share.worker; partition < PARTITIONS; partition += share.workers) {
    const titles = new Map<string, FoldedTitle>();
    for (let reader = 0; fs.existsSync(partFile(out, reader, partition)); reader += 1) {
      const file = partFile(out, reader, partition);
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (line === '') {
          continue;
        }
        const [key, popularity, score, artist, title] = line.split('\t');
        const row = recordingOf(popularity, score, artist, title);
        const folded = titles.get(key);
        if (folded === undefined) {
          titles.set(key, { popularity: row.popularity, recordings: 1, best: row });
          continue;
        }
        folded.popularity += row.popularity;
        folded.recordings += 1;
        if (outranks(row, folded.best)) {
          folded.best = row;
        }
      }
      fs.rmSync(file);
    }
    const lines = [];
    for (const [key, { popularity, recordings, best }] of titles) {
      lines.push(`${key}\t${popularity}\t${recordings}\t${best.artist}\t${best.title}`);
    }
    fs.writeFileSync(foldedFile(out, partition), lines.join('\n') + '\n');
  }
}

export function mergeTitles(out: string, keyed: KeyResult[], normalizerVersion: number): BuildMeta {
  const agg = fs.openSync(path.join(out, 'agg.tsv'), 'w');
  let titles = 0;
  for (let partition = 0; partition < PARTITIONS; partition += 1) {
    const text = fs.readFileSync(foldedFile(out, partition), 'utf8');
    titles += text.split('\n').length - 1;
    fs.writeSync(agg, text);
    fs.rmSync(foldedFile(out, partition));
  }
  fs.closeSync(agg);

  const sum = (count: (stats: KeyStats) => number) => keyed.reduce((total, { stats }) => total + count(stats), 0);
  const scores = keyed.flatMap(({ scoreSample }) => scoreSample).sort((a, b) => a - b);
  const quantile = (share: number) => scores[Math.min(scores.length - 1, Math.floor(share * scores.length))];
  return {
    normalizerVersion,
    rows: sum((stats) => stats.rows),
    kept: sum((stats) => stats.kept),
    empty: sum((stats) => stats.empty),
    tooLong: sum((stats) => stats.tooLong),
    bad: sum((stats) => stats.bad),
    byWords: [1, 2, 3, 4, 5].map((words) => sum((stats) => stats.byWords[words])),
    titles,
    scoreQuantiles: [0, 0.1, 0.5, 0.9, 1].map(quantile),
  };
}
