import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { linesOf } from './lines.ts';

export type Dump = { kind: 'folder'; dir: string } | { kind: 'archive'; file: string };

export type Share = { worker: number; workers: number };

export const REDIRECTS_CSV = 'canonical_recording_redirect.csv';
export const RECORDINGS_CSV = 'canonical_musicbrainz_data.csv';

const ARCHIVE_SUFFIX = '.tar.zst';
const WHOLE: Share = { worker: 0, workers: 1 };

export function openDump(location: string): Dump {
  if (location.endsWith(ARCHIVE_SUFFIX)) {
    return { kind: 'archive', file: location };
  }
  const canonical = path.join(location, 'canonical');
  return { kind: 'folder', dir: fs.existsSync(path.join(canonical, RECORDINGS_CSV)) ? canonical : location };
}

// An archive can only be read start to end, so the share applies to folders only.
export function csvLines(dump: Dump, name: string, share = WHOLE, limit = Infinity): AsyncGenerator<string> {
  const lines = dump.kind === 'archive' ? archiveLines(dump.file, name) : fileLines(path.join(dump.dir, name), share);
  return take(lines, limit);
}

export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) {
    return line.split(',');
  }
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char !== '"') {
        field += char;
      } else if (line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = false;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      fields.push(field);
      field = '';
    } else {
      field += char;
    }
  }
  fields.push(field);
  return fields;
}

async function* take(lines: AsyncGenerator<string>, limit: number): AsyncGenerator<string> {
  let taken = 0;
  for await (const line of lines) {
    yield line;
    taken += 1;
    if (taken >= limit) {
      return;
    }
  }
}

async function* fileLines(file: string, { worker, workers }: Share): AsyncGenerator<string> {
  const size = fs.statSync(file).size;
  const start = Math.floor((size * worker) / workers);
  const end = Math.floor((size * (worker + 1)) / workers);
  // Starting one byte early makes the first line the header, the end of the share before, or the empty rest of a
  // line that ended there, so it is always skipped. The read runs past the end to finish the share's last line.
  const from = Math.max(0, start - 1);
  const stream = fs.createReadStream(file, { start: from, end: end + (1 << 18), highWaterMark: 1 << 22 });
  let lineStart = from;
  // The skipped line may begin inside a character, so it is cut off as bytes, before anything is decoded.
  async function* afterFirstLine(): AsyncGenerator<Buffer> {
    let skipping = true;
    for await (const chunk of stream) {
      if (!skipping) {
        yield chunk;
        continue;
      }
      const newline = chunk.indexOf(0x0a);
      lineStart += newline < 0 ? chunk.length : newline + 1;
      if (newline >= 0) {
        skipping = false;
        yield chunk.subarray(newline + 1);
      }
    }
  }
  for await (const line of linesOf(afterFirstLine())) {
    const at = lineStart;
    lineStart += Buffer.byteLength(line) + 1;
    if (at >= end) {
      break;
    }
    yield line;
  }
}

async function* archiveLines(archive: string, name: string): AsyncGenerator<string> {
  const member = `${path.basename(archive, ARCHIVE_SUFFIX)}/canonical/${name}`;
  const zstd = spawn('zstd', ['-dcq', archive], { stdio: ['ignore', 'pipe', 'inherit'] });
  const tar = spawn('tar', ['-xOf', '-', member], { stdio: [zstd.stdout, 'pipe', 'inherit'] });
  zstd.stdout.destroy();
  const finished = Promise.all([succeeded(zstd, tar), succeeded(tar, zstd)]);
  finished.catch(() => {});
  let readToEnd = false;
  let header = true;
  let held: string | undefined;
  try {
    for await (const line of linesOf(tar.stdout)) {
      if (held !== undefined) {
        yield held;
      }
      held = header ? undefined : line;
      header = false;
    }
    readToEnd = true;
  } finally {
    if (!readToEnd) {
      zstd.kill();
      tar.kill();
    }
  }
  // A cut-off archive ends in half a line, so the last line waits until zstd and tar have exited cleanly.
  await finished;
  if (held !== undefined) {
    yield held;
  }
}

// A failed zstd or tar stops the other, so a broken archive ends the build instead of leaving it waiting.
function succeeded(child: ChildProcess, partner: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (reason: string) => {
      partner.kill();
      reject(new Error(`${child.spawnfile} ${reason}`));
    };
    child.once('error', (error) => failed(error.message));
    child.once('exit', (code, signal) => (code === 0 ? resolve() : failed(`exited with ${code ?? signal}`)));
  });
}
