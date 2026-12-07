# songspell-index

This repository builds the song title index that [Songspell](https://github.com/thomasmny/Songspell) looks phrases up
in. Songspell turns a message into a playlist by finding the runs of words that are song titles. Searching Spotify for
every run of words would mean a great many requests per message, so the app checks the runs against this static list
of titles first. The list is built once a month from the
[MusicBrainz canonical data dump](https://data.metabrainz.org/pub/musicbrainz/canonical_data/) and served from GitHub
Pages at `https://thomasmny.github.io/songspell-index/`.

## What is in the index

The index has one entry per distinct title of one to five words. Titles are keyed the way the app keys a message:
lowercase, without punctuation or accents, and without extras such as "(feat. X)" or " - Remastered". The build imports
the app's `src/match/text.ts` to do this, so the index and the app cannot disagree on spelling.

Each entry also has a popularity class and an artist. The popularity class is the base-2 logarithm of the number of
recordings with that title, capped at 9. A canonical recording counts once for itself and once for every recording the
dump redirects to it. The artist comes from the best of those recordings. A named artist wins over "Various Artists",
then the more popular recording wins, then the better release rank.

A full build has about 12.6 million titles in 10,687 shards, 211 MB in all.

## How the app reads it

The app downloads `manifest.json` first. For each word of a message, it works out which shard holds the titles that
start at that word, using the word and the two after it. It downloads those shards and looks up every phrase of up to
five words. A message of 50 words reads about 50 shards, roughly 1.5 MB.

The app has its own copy of the layout rules in `src/match/title-index.ts`. It refuses a manifest with another format
version or another `normalizer`.

## File layout

```
manifest.json
s/<n>.<hash>.bin          plain shards, n = fnv(w1) % shards
h/<id>-<k>.<hash>.bin     a busy first word w1, cut into pieces by the second word
g/<id>-<k>.<hash>.bin     a busy pair w1 w2, cut into pieces by the third word
build-meta.json           counts from the build, read by the next build's gate
summary.json              shard counts and sizes
```

Each shard is gzip text with one title per line, sorted by key:

```
key<TAB>popularity class<TAB>artist
```

The files end in `.bin` so that no server or CDN unpacks them on the way. The hash in a file name is the first eight
hex digits of the SHA-256 of its bytes. A file never changes under its name, so clients can cache it forever.

Titles are grouped by their first word, and most first words share the plain shards. A first word with too many titles
gets shards of its own in `h/`, one piece per hash of the second word. A pair of first words that is still too big is
cut again by the third word into `g/`. A title shorter than the word that cuts its shard is copied into every piece,
so one shard answers every phrase that starts at a given word of a message. `scripts/layout.ts` has the exact rules,
including how the `<id>` of a busy word or pair is made.

`manifest.json` has these fields:

| Field        | Value                                                                                |
| ------------ | ------------------------------------------------------------------------------------ |
| `v`          | Format version, currently 2.                                                         |
| `built`      | Build date, `YYYY-MM-DD`.                                                            |
| `normalizer` | The app's `NORMALIZER_VERSION` that the keys were made with.                         |
| `titles`     | Number of titles.                                                                    |
| `shards`     | Number of plain shards.                                                              |
| `bySecond`   | Pieces per busy first word, such as `{ "love": 5 }`.                                 |
| `byThird`    | Pieces per busy pair, such as `{ "i love": 4 }`.                                     |
| `plain`      | Hash of each plain shard by its number, or `""` when the shard is empty.             |
| `files`      | Hash of each `h/` and `g/` piece by its id, such as `{ "h/1thtbr8-1": "ec75a6f7" }`. |

## Building it yourself

You need Node 24 or later and a checkout of the app. The scripts are TypeScript that Node runs directly, so there is
nothing to install or compile.

Download a dump from the MusicBrainz canonical data page. Pass either the `.tar.zst` archive as it is, or the folder
you unpacked it into:

```sh
node scripts/build.ts path/to/musicbrainz-canonical-dump-20261203-080003.tar.zst path/to/Songspell
node scripts/gate.ts site
```

Reading the archive needs `zstd` and `tar` on your path. The build streams the two CSV files it needs out of the
archive without unpacking it. An unpacked folder is faster, because several workers can then read the large CSV file
at once.

The index lands in `site/`, ready to publish. Intermediate files go to `out/`. Both folders are emptied at the start
of every build. The dump has about 32 million rows, so a full build takes a while.

To try a change quickly, build from the first rows of each CSV file only:

```sh
node scripts/build.ts path/to/dump path/to/Songspell --sample 200000
```

A small sample may lack some of the well-known titles that the gate looks for, so the gate can fail on it.

Other options are `--workers` (4 by default, and it must divide the 8000 plain shards), `--out` and `--site`.

Run the tests with `npm test`. Type-check with `npm install` and then `npm run typecheck`. Format with
`npx prettier --write .`.

## The monthly rebuild

`.github/workflows/rebuild.yml` runs at 08:17 UTC on the 5th of every month. That is 09:17 in Berlin in winter and
10:17 in summer. The minute is off the hour because GitHub delays or drops scheduled runs at the top of it. The
canonical dump comes out around the 3rd, so the run picks up the newest one. You can also start it from the Actions tab
and name a dump folder to build from. It does not run on push.

GitHub switches off the schedule of a public repository after 60 days without activity, so a small job in the workflow
enables the workflow again on every run.

A run downloads the newest dump, about 2.2 GB, and checks its SHA-256. It then builds the index from the archive, runs
the gate and deploys the site to Pages.

The workflow needs these repository settings:

- Pages, with "GitHub Actions" as the source.
- The variable `APP_REPO`, the app's repository, such as `thomasmny/Songspell`.
- The secret `APP_DEPLOY_KEY`, the private half of a read-only deploy key on `APP_REPO`. A public app repository
  needs none, and the checkout falls back to the workflow token.
- The secret `MB_CONTACT`, an email address or URL. It goes into the User-Agent of every request to MetaBrainz, who
  ask automated clients to say how to reach them. Keep it in the secret and out of the repository.
- Optionally the variable `APP_REF`, the branch, tag or commit of the app to build against. It defaults to `main`.

The gate, `scripts/gate.ts`, fails the run before the deploy job when any of these hold. The previous index then stays
online.

- A file the manifest names is missing or does not match its hash, or a shard folder holds a file the manifest does not
  name.
- The index is larger than 300 MB.
- One of six well-known titles, such as "dont stop me now", is not in the shard that the layout points to.
- The new build has more than 15% fewer titles than the one online.

The size check against the previous build is skipped when the site has no `build-meta.json` yet, as on the first run.
Any answer other than 200 or 404 from the site stops the run.

## Changing the format

The app only reads an index it understands, so a change here usually needs a change in the app too.

- **Line or manifest format.** Bump `FORMAT_VERSION` in `scripts/manifest.ts` and the matching `v` in the app's
  `src/match/title-index.ts`. The app accepts only the version it was built for, so release the app change and then
  start the workflow by hand right away. Until the new index is online, the new app finds no index it can read.
- **Shard layout.** Change `scripts/layout.ts` and the app's `src/match/title-index.ts` the same way. Then regenerate
  the fixture with `node scripts/make-layout-fixture.ts > layout-fixture.json` and copy it to the app as
  `src/match/title-index.fixture.json`. The tests on both sides check their rules against that file.
- **Normalisation.** When the app's `NORMALIZER_VERSION` changes, the index has to be rebuilt before that app version
  is released.

## Limits

Titles longer than five words are not in the index. Each key has one artist, so two different songs with the same
title share the entry of the more popular one. Popularity counts recordings, not plays, which favours titles that have
been recorded many times.

## License

The code is under the MIT license, see [LICENSE](LICENSE). The index is made from MusicBrainz canonical data, which the
[MetaBrainz Foundation](https://metabrainz.org/) publishes under CC0. Thanks to MetaBrainz and the MusicBrainz editors
for the data.
