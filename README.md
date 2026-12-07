# songspell-index

The list of song titles that [Songspell](https://github.com/thomasmny/Songspell) reads. It is built from the
[MusicBrainz canonical data dump](https://data.metabrainz.org/pub/musicbrainz/canonical_data/) and published as static
files on this repository's GitHub Pages site, `https://thomasmny.github.io/songspell-index/`.

## What is in it

One entry per distinct song title of one to five words, after the same normalisation the app applies to a message
(`src/match/text.ts` in the app: lowercase, no punctuation or accents, no "(feat. X)" or " - Remastered" extras). Each
entry has the title's key, a popularity class from 0 (one recording) to 9 (512 or more recordings, counting the
recordings the dump redirects to a canonical one), and the artist of the most popular recording.

The last build has 12.6 million titles in 10,687 shards, 211 MB in all. A message of about 50 words reads about 50 shards,
1.5 MB.

## Layout

`manifest.json` names every file by the first eight hex digits of the SHA-256 of its bytes, so a shard never changes under
its name and can be cached for good:

```
manifest.json                  { v, built, normalizer, titles, shards, bySecond, byThird, plain, files }
s/<n>.<hash>.bin               a plain shard, n = fnv(first word) % shards
h/<fnv(w1) base36>-<k>.<hash>.bin    first words with too many titles, cut by the second word
g/<fnv(w1 w2) base36>-<k>.<hash>.bin   first-two-word pairs that are still too big, cut by the third word
```

Each shard is gzip, one title per line: `key<TAB>popularity<TAB>artist`. The files end in `.bin` so that a server or a
CDN never unpacks them on the way. A title shorter than the word that cuts a shard is copied into every piece of that
shard, so one shard answers every phrase that starts at a given word.

`scripts/layout.mjs` is how a key is assigned to a shard. The app has the same rules in `src/match/title-index.ts`, and
both read `layout-fixture.json` in their tests. Change one side and the other side's test fails.

`normalizer` is the app's `NORMALIZER_VERSION` that the keys were made with. The app refuses an index built for another
version, so a change to the app's normalisation needs a rebuild before the app is deployed.

## Rebuilding

The workflow `.github/workflows/rebuild.yml` runs on the 6th of every month and on demand (Actions, "rebuild-title-index",
optionally with a dump folder name). It downloads the 2.2 GB dump, checks its checksum, builds the shards in four
processes, runs the gate and deploys to Pages. The dump is streamed out of the archive and never unpacked on disk.

Repository settings it needs:

- Pages, source "GitHub Actions".
- Variable `APP_REPO`: the app's repository, such as `thomasmny/Songspell`. Its `src/match/text.ts` is read.
- Variable `MB_CONTACT`: the contact address or URL sent in the User-Agent to MetaBrainz, as their rate-limiting rules ask.
- Variable `APP_REF` (optional): the branch, tag or commit of the app to read. It defaults to `rewrite-typescript`; set
  it to the branch the app is released from.

The gate (`scripts/gate.mjs`) fails the run before the deploy step, so the previous index keeps being served, when:

- a file named by the manifest is missing, or its content does not match its hash, or a file the manifest does not name is present;
- the files add up to more than 300 MB;
- one of a few spot titles (such as "dont stop me now") is not found in the shard the layout points to;
- the title count is more than 15% below the previous build's, which the workflow reads from `build-meta.json` on the live site.

To build by hand, see the commands in the workflow. `scripts/build.sh` runs the first half (counting and merging titles)
for a dump already unpacked on disk. It needs Node 24, and the dump has 32 million rows, so it takes a while.

`node --test scripts/layout.test.mjs` checks the shard layout against the fixture.

## Notes

- MetaBrainz asks automated clients to identify themselves; the workflow sends a User-Agent with a contact address.
- MusicBrainz data is CC0, except where it says otherwise; the dump's own licence notes apply to the dump.
