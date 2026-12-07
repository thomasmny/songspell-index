import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { csvLines, splitCsvLine, type Dump } from './dump.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dump-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

async function collect(lines: AsyncGenerator<string>): Promise<string[]> {
  const all: string[] = [];
  for await (const line of lines) {
    all.push(line);
  }
  return all;
}

test('workers that share a file read every data line once, in order', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'dump-'));
  const rows = Array.from({ length: 200 }, (_, index) => `${index},${'x'.repeat(index % 17)}`);
  fs.writeFileSync(path.join(dir, 'rows.csv'), ['id,text', ...rows].join('\n') + '\n');
  const dump = { kind: 'folder', dir } as const;
  for (let workers = 1; workers <= 7; workers += 1) {
    const shares = await Promise.all(
      Array.from({ length: workers }, (_, worker) => collect(csvLines(dump, 'rows.csv', { worker, workers }))),
    );
    assert.deepEqual(shares.flat(), rows, `${workers} workers`);
  }
  assert.deepEqual(await collect(csvLines(dump, 'rows.csv', undefined, 3)), rows.slice(0, 3));
});

test('quoted fields keep their commas and doubled quotes', () => {
  assert.deepEqual(splitCsvLine('1,"Hello, ""World""",x'), ['1', 'Hello, "World"', 'x']);
  assert.deepEqual(splitCsvLine('a,b,,c'), ['a', 'b', '', 'c']);
});

const FIELDS = ['plain', 'Nette\u{2028}Rabenv\u{e4}ter', '\u{2029}', 'caf\u{e9}\u{2028}'];

function rowsWithSeparators(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `${index},${FIELDS[index % FIELDS.length]}${'x'.repeat(index % 11)}`,
  );
}

test('a line separator inside a field does not split the row', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'dump-'));
  const dump: Dump = { kind: 'folder', dir };
  for (const count of [20, 200]) {
    const rows = rowsWithSeparators(count);
    fs.writeFileSync(path.join(dir, 'rows.csv'), ['id,text', ...rows].join('\n') + '\n');
    for (const workers of [1, 2, 3, 4, 5, 7, 9]) {
      const shares: string[][] = await Promise.all(
        Array.from({ length: workers }, (_, worker): Promise<string[]> =>
          collect(csvLines(dump, 'rows.csv', { worker, workers })),
        ),
      );
      assert.deepEqual(shares.flat(), rows, `${count} rows, ${workers} workers`);
    }
  }
});

const ARCHIVE_NAME = 'dump-20260101-000000';

function writeArchive(rows: string[]): { dump: Dump; truncate: (bytes: number) => void } {
  const dir = fs.mkdtempSync(path.join(scratch, 'archive-'));
  const canonical = path.join(dir, 'stage', ARCHIVE_NAME, 'canonical');
  fs.mkdirSync(canonical, { recursive: true });
  fs.writeFileSync(path.join(canonical, 'rows.csv'), ['id,text', ...rows].join('\n') + '\n');
  const file = path.join(dir, `${ARCHIVE_NAME}.tar.zst`);
  execFileSync('tar', ['-cf', file, '-C', path.join(dir, 'stage'), ARCHIVE_NAME]);
  return { dump: { kind: 'archive', file }, truncate: (bytes) => fs.truncateSync(file, bytes) };
}

// The archive is a plain tar file. This zstd copies it through and then exits with the code it is given.
async function withFakeZstd<T>(exitCode: number, run: () => Promise<T>): Promise<T> {
  const bin = fs.mkdtempSync(path.join(scratch, 'fakebin-'));
  fs.writeFileSync(path.join(bin, 'zstd'), '#!/bin/sh\ncat "$2"\nexit "$FAKE_ZSTD_EXIT"\n', { mode: 0o755 });
  const saved = { PATH: process.env.PATH, FAKE_ZSTD_EXIT: process.env.FAKE_ZSTD_EXIT };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  process.env.FAKE_ZSTD_EXIT = String(exitCode);
  try {
    return await run();
  } finally {
    process.env.PATH = saved.PATH;
    process.env.FAKE_ZSTD_EXIT = saved.FAKE_ZSTD_EXIT;
  }
}

test('an archive is read start to end, header skipped', async () => {
  const rows = rowsWithSeparators(500);
  const { dump } = writeArchive(rows);
  const read = await withFakeZstd(0, () => collect(csvLines(dump, 'rows.csv')));
  assert.deepEqual(read, rows);
});

test('an archive read stops at the limit', async () => {
  const rows = rowsWithSeparators(500);
  const { dump } = writeArchive(rows);
  const read = await withFakeZstd(0, () => collect(csvLines(dump, 'rows.csv', undefined, 3)));
  assert.deepEqual(read, rows.slice(0, 3));
});

test('a zstd that fails after all its output still fails the read', async () => {
  const { dump } = writeArchive(rowsWithSeparators(500));
  await assert.rejects(
    withFakeZstd(3, () => collect(csvLines(dump, 'rows.csv'))),
    /zstd exited with 3/,
  );
});

test('a truncated archive fails the read', async () => {
  const { dump, truncate } = writeArchive(rowsWithSeparators(2000));
  truncate(512 + 4096);
  await assert.rejects(
    withFakeZstd(0, () => collect(csvLines(dump, 'rows.csv'))),
    /tar exited with/,
  );
});

test('a member that is not in the archive fails the read', async () => {
  const { dump } = writeArchive(rowsWithSeparators(5));
  await assert.rejects(
    withFakeZstd(0, () => collect(csvLines(dump, 'other.csv'))),
    /tar exited with/,
  );
});
