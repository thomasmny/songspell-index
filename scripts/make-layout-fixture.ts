import { layoutOf, shardId } from './layout.ts';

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
const cases = triples.map(([first, second, third]) => ({
  first,
  second,
  third,
  id: shardId(layout, first, second, third),
}));
console.log(JSON.stringify({ manifest, cases }, null, 2));
