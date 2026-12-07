// Build the title index aggregate from the MusicBrainz canonical dump. Run through build.sh.
//   node --experimental-strip-types build.mjs counts <canonical-dir> <app-repo> <out-dir>
//   node --experimental-strip-types build.mjs part <canonical-dir> <app-repo> <out-dir> <i> <of>   (byte range i of <of>)
//   node --experimental-strip-types build.mjs agg <canonical-dir> <app-repo> <out-dir> <i> <of>    (partitions p where p % of == i)
//   node --experimental-strip-types build.mjs merge <canonical-dir> <app-repo> <out-dir>
// counts: popularity of a canonical recording = 1 + the number of recordings the dump redirects to it.
// part:   normalise each recording title with the app's own normalizeTitle, keep 1-5 word titles, write into P hash partitions.
// agg:    per partition, merge rows by normalised title.
// merge:  concatenate partitions into agg.tsv and write build-meta.json.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const [mode, canonDir, repo, outDir, iS = '0', ofS = '1'] = process.argv.slice(2);
const I = Number(iS), OF = Number(ofS);
const P = 64;
const { titleKeys, NORMALIZER_VERSION } = await import(path.join(repo, 'src/match/text.ts'));
const t0 = Date.now();
const log = (...a) => console.error(((Date.now() - t0) / 1000).toFixed(0) + 's', mode, I, ...a);
const key48 = (u) => parseInt(u.slice(0, 12), 16); // 48-bit uuid prefix; collisions are negligible for a popularity count
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };

// Lines of file between byte offsets [start, end): a line belongs to the range holding its first byte.
async function eachLine(file, start, end, fn) {
  if (process.env.STDIN === '1') { // the whole member piped in, e.g. zstd -dc dump.tar.zst | tar -xOf - '*/canonical_musicbrainz_data.csv'
    let header = true;
    for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) { if (header) { header = false; continue; } fn(line); }
    return;
  }
  const size = fs.statSync(file).size;
  const from = start === 0 ? 0 : start - 1; // read one byte early so we can tell whether start is a line start
  const rl = readline.createInterface({ input: fs.createReadStream(file, { start: from, end: Math.min(end, size) + 4096 * 64, highWaterMark: 1 << 22 }), crlfDelay: Infinity });
  let pos = from, skipFirst = start !== 0, first = true;
  for await (const line of rl) {
    const len = Buffer.byteLength(line) + 1;
    const lineStart = pos;
    pos += len;
    if (skipFirst) { skipFirst = false; continue; } // partial line that belongs to the previous range
    if (lineStart >= end) break;
    if (first && start === 0) { first = false; continue; } // header
    fn(line);
  }
}
function parseCsv(line) {
  if (!line.includes('"')) return line.split(',');
  const out = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c; }
    else if (c === '"') inQ = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur); return out;
}
const rangeOf = (file) => { if (process.env.STDIN === '1') return [0, 0]; const size = fs.statSync(file).size; return [Math.floor((size * I) / OF), Math.floor((size * (I + 1)) / OF)]; };
const countsFile = path.join(outDir, 'counts.bin');

if (mode === 'counts') {
  const counts = new Map();
  let n = 0;
  const f = path.join(canonDir, 'canonical_recording_redirect.csv');
  await eachLine(f, 0, fs.statSync(f).size, (line) => { const k = key48(line.split(',')[1]); counts.set(k, (counts.get(k) ?? 0) + 1); n++; });
  const keys = new Float64Array(counts.size), vals = new Uint32Array(counts.size);
  let j = 0; for (const [k, v] of counts) { keys[j] = k; vals[j] = v; j++; }
  fs.writeFileSync(countsFile, Buffer.concat([Buffer.from(new BigUint64Array([BigInt(counts.size)]).buffer), Buffer.from(keys.buffer), Buffer.from(vals.buffer)]));
  log('redirect rows', n, 'canonical recordings with redirects', counts.size);
} else if (mode === 'part') {
  const buf = fs.readFileSync(countsFile);
  const size = Number(buf.readBigUInt64LE(0));
  const keys = new Float64Array(buf.buffer.slice(buf.byteOffset + 8, buf.byteOffset + 8 + size * 8));
  const vals = new Uint32Array(buf.buffer.slice(buf.byteOffset + 8 + size * 8, buf.byteOffset + 8 + size * 12));
  const counts = new Map(); for (let j = 0; j < size; j++) counts.set(keys[j], vals[j]);
  fs.mkdirSync(path.join(outDir, 'parts'), { recursive: true });
  const outs = Array.from({ length: P }, (_, p) => fs.createWriteStream(path.join(outDir, 'parts', 'w' + I + '-p' + p + '.tsv'), { highWaterMark: 1 << 20 }));
  const stat = { rows: 0, kept: 0, byWords: [0, 0, 0, 0, 0, 0], empty: 0, tooLong: 0, bad: 0 };
  const scoreSample = [];
  const f = path.join(canonDir, 'canonical_musicbrainz_data.csv');
  const [a, b] = rangeOf(f);
  await eachLine(f, a, b, (line) => {
    stat.rows++;
    const r = parseCsv(line);
    if (r.length !== 10) { stat.bad++; return; }
    const title = r[7];
    // The keys the app gives a title once "(feat. X)" and " - Live" extras are cut off: "Don't Stop" is also "do not stop",
    // "Spider-Man" is also "spider man", "&" is also "and". With no extras the plain keys are `exact`, with extras `decorated`.
    const k = titleKeys(title);
    const keys = k.decorated.length > 0 ? k.decorated : k.exact;
    const score = Number(r[9]);
    if (stat.rows % 997 === 0) scoreSample.push(score);
    const pop = 1 + (counts.get(key48(r[6])) ?? 0);
    const artist = r[3].replace(/[\t\n]/g, ' '), shown = title.replace(/[\t\n]/g, ' ');
    let any = false;
    for (const norm of keys) {
      if (norm === '') continue;
      let words = 1;
      for (let j = 0; j < norm.length; j++) if (norm.charCodeAt(j) === 32) { words++; if (words > 5) break; }
      if (words > 5) { stat.tooLong++; continue; }
      any = true; stat.kept++; stat.byWords[words]++;
      outs[fnv(norm) % P].write(norm + '\t' + pop + '\t' + score + '\t' + artist + '\t' + shown + '\n');
    }
    if (!any) stat.empty++;
    if (stat.rows % 1000000 === 0) log('rows', stat.rows);
  });
  await Promise.all(outs.map((o) => new Promise((res) => o.end(res))));
  fs.writeFileSync(path.join(outDir, 'part-stat-' + I + '.json'), JSON.stringify({ stat, scoreSample }));
  log('done', JSON.stringify(stat));
} else if (mode === 'agg') {
  for (let p = I; p < P; p += OF) {
    const m = new Map();
    for (let w = 0; ; w++) {
      const f = path.join(outDir, 'parts', 'w' + w + '-p' + p + '.tsv');
      if (!fs.existsSync(f)) break;
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        if (line === '') continue;
        const [norm, pop, score, artist, title] = line.split('\t');
        const popN = Number(pop), scoreN = Number(score);
        const e = m.get(norm);
        // Representative: a named artist beats "Various Artists", then more popular, then better release rank.
        const va = artist === 'Various Artists';
        if (e === undefined) m.set(norm, { pop: popN, n: 1, bestVa: va, bestPop: popN, bestScore: scoreN, artist, title });
        else {
          e.pop += popN; e.n++;
          if ((e.bestVa && !va) || (e.bestVa === va && (popN > e.bestPop || (popN === e.bestPop && scoreN < e.bestScore)))) { e.bestVa = va; e.bestPop = popN; e.bestScore = scoreN; e.artist = artist; e.title = title; }
        }
      }
    }
    const lines = [];
    for (const [norm, e] of m) lines.push(norm + '\t' + e.pop + '\t' + e.n + '\t' + e.artist + '\t' + e.title);
    fs.writeFileSync(path.join(outDir, 'agg-' + p + '.tsv'), lines.join('\n') + '\n');
    log('partition', p, 'titles', m.size);
  }
} else if (mode === 'merge') {
  const agg = fs.openSync(path.join(outDir, 'agg.tsv'), 'w');
  let titles = 0;
  for (let p = 0; p < P; p++) { const t = fs.readFileSync(path.join(outDir, 'agg-' + p + '.tsv'), 'utf8'); titles += t.split('\n').length - 1; fs.writeSync(agg, t); }
  fs.closeSync(agg);
  const stats = fs.readdirSync(outDir).filter((f) => f.startsWith('part-stat-')).map((f) => JSON.parse(fs.readFileSync(path.join(outDir, f), 'utf8')));
  const sum = (k) => stats.reduce((s, x) => s + x.stat[k], 0);
  const scores = stats.flatMap((x) => x.scoreSample).sort((a, b) => a - b);
  fs.writeFileSync(path.join(outDir, 'build-meta.json'), JSON.stringify({ normalizerVersion: NORMALIZER_VERSION, rows: sum('rows'), kept: sum('kept'), empty: sum('empty'), tooLong: sum('tooLong'), bad: sum('bad'), byWords: [1, 2, 3, 4, 5].map((w) => stats.reduce((s, x) => s + x.stat.byWords[w], 0)), titles, scoreQuantiles: [0, 0.1, 0.5, 0.9, 1].map((q) => scores[Math.min(scores.length - 1, Math.floor(q * scores.length))]) }, null, 1));
  log('merged', titles);
}
