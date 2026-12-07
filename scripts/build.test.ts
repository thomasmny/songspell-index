import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'build-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const BUILD = fileURLToPath(new URL('./build.ts', import.meta.url));

// The build empties its output folders, so it runs in an empty folder of its own.
function build(...args: string[]) {
  const cwd = fs.mkdtempSync(path.join(scratch, 'build-'));
  return spawnSync(process.execPath, [BUILD, ...args], { cwd, encoding: 'utf8' });
}

test('--workers must divide the number of plain shards', () => {
  for (const workers of ['3', '-4', '2.5', 'x']) {
    const result = build('dump', 'app', `--workers=${workers}`);
    assert.equal(result.status, 2, `--workers ${workers}`);
    assert.match(result.stderr, /--workers must divide 8000/);
  }
});

test('a worker count that divides the plain shards gets past the check', () => {
  const result = build('dump', 'app', '--workers', '4');
  assert.doesNotMatch(result.stderr, /--workers must divide/);
});

test('the build needs a dump and an app, and a sample above zero', () => {
  for (const args of [['dump'], ['dump', 'app', 'extra'], ['dump', 'app', '--sample', '0']]) {
    const result = build(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /^usage:/);
  }
});
