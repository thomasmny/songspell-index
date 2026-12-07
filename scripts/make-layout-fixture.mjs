// Writes layout-fixture.json: shard ids for some words under a made-up layout, which the app's tests read too.
// usage: node make-layout-fixture.mjs > ../layout-fixture.json
import { layoutOf, shardId } from './layout.mjs';

const manifest = {
  shards: 8000,
  bySecond: { i: 3, love: 5, constructor: 2 },
  byThird: { 'i love': 4, 'love me': 2 },
};
const layout = layoutOf(manifest);
const triples = [
  ['hello', 'world', 'again'],
  ['hello', '', ''],
  ['i', 'love', 'you'],
  ['i', 'love', ''],
  ['i', 'am', 'here'],
  ['i', '', ''],
  ['love', 'me', 'tender'],
  ['love', 'me', ''],
  ['love', 'story', 'of'],
  ['constructor', 'works', 'too'],
  ['constructor', '', ''],
  ['toString', 'is', 'a'],
  ['über', 'alles', ''],
  ['日本', '語', 'の'],
];
console.log(
  JSON.stringify(
    { manifest, cases: triples.map(([first, second, third]) => ({ first, second, third, id: shardId(layout, first, second, third) })) },
    null,
    1,
  ),
);
