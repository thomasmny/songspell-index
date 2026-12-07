import { csvLines, REDIRECTS_CSV, type Dump } from './dump.ts';

// Canonical recording to the number of recordings the dump redirects to it.
export type RedirectCounts = Map<number, number>;

// The first 48 bits of a recording MBID. Two recordings that share them would only add up their popularity, and
// among some 30 million recordings that is rare enough to ignore.
export function recordingKey(mbid: string): number {
  return parseInt(mbid.slice(0, 12), 16);
}

export async function countRedirects(dump: Dump, limit: number): Promise<RedirectCounts> {
  const counts: RedirectCounts = new Map();
  for await (const line of csvLines(dump, REDIRECTS_CSV, undefined, limit)) {
    const canonical = recordingKey(line.split(',')[1]);
    counts.set(canonical, (counts.get(canonical) ?? 0) + 1);
  }
  return counts;
}
