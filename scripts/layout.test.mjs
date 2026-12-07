import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { fileName, layoutOf, shardId } from './layout.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('../layout-fixture.json', import.meta.url), 'utf8'));

test('shard ids match the fixture the app reads', () => {
  const layout = layoutOf(fixture.manifest);
  for (const { first, second, third, id } of fixture.cases) {
    assert.equal(shardId(layout, first, second, third), id, `${first} ${second} ${third}`);
  }
});

test('a word that is a property of Object does not pick up a prototype member', () => {
  const layout = layoutOf({ shards: 10, bySecond: {}, byThird: {} });
  assert.match(shardId(layout, 'constructor', 'x', 'y'), /^s\/\d$/u);
});

test('files end in .bin', () => {
  assert.equal(fileName('s/3', 'abcd1234'), 's/3.abcd1234.bin');
});
