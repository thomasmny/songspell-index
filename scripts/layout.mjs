// How a title key is assigned to a shard file. The app has the same rules in src/match/title-index.ts, and both read
// layout-fixture.json in their tests, so a change here that the app does not follow fails a test on one side.
//
// A title key is its words joined by single spaces. Titles are grouped by their first word w1:
//   - an ordinary first word goes to plain shard s/<fnv(w1) % shards>;
//   - a first word with too many titles (bySecond[w1] = k) is cut by its second word w2: h/<base36 fnv(w1)>-<fnv(w2) % k>;
//   - a pair w1 w2 with too many titles (byThird["w1 w2"] = k) is cut by its third word w3:
//     g/<base36 fnv(w1 + " " + w2)>-<fnv(w3) % k>.
// A title shorter than the word that cuts a shard is copied into every piece of that shard, so one shard answers every
// phrase that starts at a given word of a message, whatever its length.

export function fnv(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * The shard that holds every title starting at a word whose next two words are w2 and w3 ('' past the message's end).
 */
export function shardId(layout, w1, w2 = '', w3 = '') {
  const pieces = layout.bySecond.get(w1);
  if (pieces === undefined) {
    return `s/${fnv(w1) % layout.shards}`;
  }
  const pair = `${w1} ${w2}`;
  const byThird = w2 === '' ? undefined : layout.byThird.get(pair);
  if (byThird !== undefined) {
    return `g/${fnv(pair).toString(36)}-${fnv(w3) % byThird}`;
  }
  return `h/${fnv(w1).toString(36)}-${fnv(w2) % pieces}`;
}

/** The layout of a manifest, with Maps: "constructor" is a word, and a plain object answers to it. */
export function layoutOf(manifest) {
  return {
    shards: manifest.shards,
    bySecond: new Map(Object.entries(manifest.bySecond)),
    byThird: new Map(Object.entries(manifest.byThird)),
  };
}

/** A neutral extension: a server may send a ".gz" file as already unpacked content, and then readers see other bytes. */
export function fileName(id, hash) {
  return `${id}.${hash}.bin`;
}
