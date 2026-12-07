import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { fileName, hashOf, layoutOf, shardId } from './layout.ts';
import { FORMAT_VERSION, type Manifest } from './manifest.ts';
import type { BuildMeta } from './titles.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const GATE = fileURLToPath(new URL('./gate.ts', import.meta.url));
const SHARDS = 16;
const SPOT_TITLES = ['dont stop me now', 'let it be', 'bohemian rhapsody', 'i will survive', 'thank you', 'hello'];

type Site = { dir: string; manifest: Manifest; meta: BuildMeta };

function shardOf(manifest: Manifest, title: string): string {
  const [w1, w2, w3] = title.split(' ');
  return shardId(layoutOf(manifest), w1, w2, w3);
}

function writeShard(site: Site, id: string, lines: string[]): string {
  const bytes = zlib.gzipSync(lines.join('\n'));
  const hash = hashOf(bytes);
  fs.mkdirSync(path.join(site.dir, path.dirname(id)), { recursive: true });
  fs.writeFileSync(path.join(site.dir, fileName(id, hash)), bytes);
  return hash;
}

function replaceShard(site: Site, id: string, lines: string[]): void {
  fs.rmSync(path.join(site.dir, fileName(id, site.manifest.plain[Number(id.slice(2))])));
  site.manifest.plain[Number(id.slice(2))] = writeShard(site, id, lines);
  writeSiteFiles(site);
}

function writeSiteFiles(site: Site): void {
  fs.writeFileSync(path.join(site.dir, 'manifest.json'), JSON.stringify(site.manifest));
  fs.writeFileSync(path.join(site.dir, 'build-meta.json'), JSON.stringify(site.meta));
}

// A site that passes the gate, with the well-known titles each in the shard the layout points to.
function makeSite(titles = SPOT_TITLES): Site {
  const manifest: Manifest = {
    v: FORMAT_VERSION,
    built: '2026-01-01',
    normalizer: 1,
    titles: titles.length,
    shards: SHARDS,
    bySecond: {},
    byThird: {},
    plain: Array(SHARDS).fill(''),
    files: {},
  };
  const meta: BuildMeta = {
    normalizerVersion: 1,
    rows: titles.length,
    kept: titles.length,
    empty: 0,
    tooLong: 0,
    bad: 0,
    byWords: [0, 0, 0, 0, 0, 0],
    titles: titles.length,
    scoreQuantiles: [],
  };
  const site: Site = { dir: fs.mkdtempSync(path.join(scratch, 'site-')), manifest, meta };
  const lines = new Map<string, string[]>();
  for (const title of titles) {
    const id = shardOf(manifest, title);
    lines.set(id, [...(lines.get(id) ?? []), `${title}\t3\tSomeone`]);
  }
  for (const [id, shard] of lines) {
    manifest.plain[Number(id.slice(2))] = writeShard(site, id, shard);
  }
  writeSiteFiles(site);
  return site;
}

function gate(...args: string[]) {
  return spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8' });
}

function previousMeta(site: Site, titles: number): string {
  const file = path.join(site.dir, '..', `previous-${path.basename(site.dir)}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...site.meta, titles }));
  return file;
}

function assertFails(result: ReturnType<typeof gate>, message: RegExp) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

test('a complete index passes', () => {
  const result = gate(makeSite().dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);
});

test('the site folder is required', () => {
  assert.equal(gate().status, 2);
});

test('a manifest of another format version fails', () => {
  const site = makeSite();
  site.manifest.v = FORMAT_VERSION + 1;
  writeSiteFiles(site);
  assertFails(gate(site.dir), /manifest version/);
});

test('a manifest from another build fails', () => {
  const normalizer = makeSite();
  normalizer.meta.normalizerVersion = 2;
  writeSiteFiles(normalizer);
  assertFails(gate(normalizer.dir), /does not match the build/);

  const titles = makeSite();
  titles.meta.titles += 1;
  writeSiteFiles(titles);
  assertFails(gate(titles.dir), /does not match the build/);
});

test('a file the manifest names but the site lacks fails', () => {
  const site = makeSite();
  const id = shardOf(site.manifest, 'hello');
  fs.rmSync(path.join(site.dir, fileName(id, site.manifest.plain[Number(id.slice(2))])));
  assertFails(gate(site.dir), /^GATE FAILED: missing s\//);
});

test('a file that does not match its hash fails', () => {
  const site = makeSite();
  const id = shardOf(site.manifest, 'hello');
  fs.writeFileSync(path.join(site.dir, fileName(id, site.manifest.plain[Number(id.slice(2))])), 'other bytes');
  assertFails(gate(site.dir), /does not match its hash/);
});

test('a file in a shard folder that the manifest does not name fails', () => {
  for (const directory of ['s', 'h', 'g']) {
    const site = makeSite();
    fs.mkdirSync(path.join(site.dir, directory), { recursive: true });
    fs.writeFileSync(path.join(site.dir, directory, 'stray.bin'), 'x');
    assertFails(gate(site.dir), new RegExp(`${directory}/stray.bin is not named`));
  }
});

test('an index over 300 MB fails', () => {
  const site = makeSite();
  const big = Buffer.alloc(300e6);
  const hash = hashOf(big);
  fs.mkdirSync(path.join(site.dir, 'h'));
  fs.writeFileSync(path.join(site.dir, fileName('h/big-0', hash)), big);
  site.manifest.files['h/big-0'] = hash;
  writeSiteFiles(site);
  assertFails(gate(site.dir), /the index is \d+ bytes/);
});

test('a well-known title that the layout does not point to a shard for fails', () => {
  const site = makeSite(SPOT_TITLES.filter((title) => title !== 'hello'));
  assertFails(gate(site.dir), /no shard for hello/);
});

test('a well-known title missing from its shard fails', () => {
  const site = makeSite();
  replaceShard(site, shardOf(site.manifest, 'hello'), ['help\t3\tSomeone']);
  assertFails(gate(site.dir), /spot title missing: hello/);
});

test('a title that only starts like a well-known one does not count', () => {
  const site = makeSite();
  replaceShard(site, shardOf(site.manifest, 'hello'), ['hello again\t3\tSomeone']);
  assertFails(gate(site.dir), /spot title missing: hello/);
});

test('an index that shrank by more than 15% fails, one that shrank less passes', () => {
  const site = makeSite();
  site.manifest.titles = site.meta.titles = 100;
  writeSiteFiles(site);
  assertFails(gate(site.dir, previousMeta(site, 118)), /titles dropped from 118 to 100/);
  assert.equal(gate(site.dir, previousMeta(site, 117)).status, 0);
});

test('the first build has no previous numbers to compare with', () => {
  const site = makeSite();
  assert.equal(gate(site.dir).status, 0);
  assert.equal(gate(site.dir, path.join(site.dir, 'no-such-file.json')).status, 0);
});
