import { type FileScan, LOCAL, SYNTAX, tokenText, type Window } from './saved';

/** A stretch of one list in one file, from the window starting at item `first` to the one ending at item `last`. */
export type Occ = Omit<Window, 'norm'> & { file: number };

/** MinHash reads overlapping shingles of this many content tokens. */
const SHINGLE = 3;
/**
 * A pair of stretches whose shingle sets overlap by Jaccard J shares one of the BANDS bands of ROWS hashes with chance
 * 1 − (1 − J^ROWS)^BANDS: 0.93 at J = 0.5, 0.42 at 0.3 and 0.15 at 0.2, so pairs that share only scattered names
 * rarely get compared.
 */
const BANDS = 20;
const ROWS = 3;
/** Share of the longer stretch's content tokens that a loosely similar copy matches in order, Deslop's `similar_min_content`. */
const MIN_SUPPORT = 0.5;
/**
 * Content tokens in a row that a loosely similar copy matches without a gap, its copied core. Without one, lists that
 * repeat a library's names under different keys, such as validators or query chains, pass MIN_SUPPORT.
 */
const MIN_CORE = 14;
/**
 * Windows one LSH bucket holds at most before it is skipped. A bucket this full holds boilerplate repeated across a file,
 * such as thousands of identical statements, whose pairs would all be compared.
 */
const MAX_BUCKET = 50;
/** Content tokens one side of an alignment holds at most, which bounds its table. */
const MAX_CONTENT = 1500;

/** A file's content tokens in order: `codes` with 0 for a local name, `tokens` their token indexes, `at[t]` how many precede token t. */
type Content = { codes: Int32Array; tokens: Int32Array; at: Int32Array };

function contentOf(scans: FileScan[]): Content[] {
  const ids = new Map<string, number>();
  return scans.map((scan) => {
    const codes: number[] = [];
    const tokens: number[] = [];
    const at = new Int32Array(scan.kinds.length + 1);
    scan.kinds.forEach((kind, i) => {
      at[i] = codes.length;
      if (kind === SYNTAX) return;
      tokens.push(i);
      if (kind === LOCAL) {
        codes.push(0);
        return;
      }
      const name = tokenText(scan, i);
      let id = ids.get(name);
      if (id === undefined) {
        id = ids.size + 1;
        ids.set(name, id);
      }
      codes.push(id);
    });
    at[scan.kinds.length] = codes.length;
    return { codes: Int32Array.from(codes), tokens: Int32Array.from(tokens), at };
  });
}

function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return h ^ (h >>> 16);
}

function bounds(content: Content[], occ: Occ): { from: number; to: number } {
  const at = content[occ.file]?.at;
  return { from: at?.[occ.tokenStart] ?? 0, to: at?.[occ.tokenEnd] ?? 0 };
}

function contentSize(content: Content[], occ: Occ): number {
  const { from, to } = bounds(content, occ);
  return to - from;
}

/** Each unit's MinHash signature, BANDS × ROWS minimums over its shingles. */
function signatures(content: Content[], units: Occ[]): Int32Array {
  const hashes = BANDS * ROWS;
  const seeds = Int32Array.from({ length: hashes }, (_, j) => mix(j + 1));
  const shingles = content.map(({ codes }) =>
    Int32Array.from({ length: Math.max(0, codes.length - SHINGLE + 1) }, (_, i) => {
      let h = 0;
      for (let k = 0; k < SHINGLE; k++) h = mix(h ^ (codes[i + k] ?? 0));
      return h;
    }),
  );
  const sig = new Int32Array(units.length * hashes);
  const leastAt = new Int32Array(hashes);
  let previous = { file: -1, from: 0, end: 0 };
  units.forEach((unit, n) => {
    const own = shingles[unit.file] ?? new Int32Array();
    const { from, to } = bounds(content, unit);
    const end = to - SHINGLE + 1;
    // Neighbouring windows overlap, so a minimum still inside this one only needs comparing with the shingles after it.
    const overlaps = previous.file === unit.file && previous.from <= from && from <= previous.end && previous.end <= end;
    // Whole 32-bit numbers with the top bit flipped compare in the same order as unsigned ones, and far faster.
    for (let j = 0; j < hashes; j++) {
      const seed = seeds[j] ?? 0;
      const holds = overlaps && (leastAt[j] ?? 0) >= from;
      let least = holds ? (sig[(n - 1) * hashes + j] ?? 0) ^ 0x80000000 : 0x7fffffff;
      let at = holds ? (leastAt[j] ?? 0) : from;
      for (let i = holds ? previous.end : from; i < end; i++) {
        const value = mix((own[i] ?? 0) ^ seed) ^ 0x80000000;
        if (value < least) {
          least = value;
          at = i;
        }
      }
      sig[n * hashes + j] = least ^ 0x80000000;
      leastAt[j] = at;
    }
    previous = { file: unit.file, from, end };
  });
  return sig;
}

/** Unit pairs that share a band. */
function candidates(units: Occ[], sig: Int32Array): [Occ, Occ][] {
  const seen = new Set<number>();
  const pairs: [Occ, Occ][] = [];
  for (let band = 0; band < BANDS; band++) {
    const buckets = new Map<number, number[]>();
    units.forEach((_, n) => {
      let h = band;
      for (let r = 0; r < ROWS; r++) h = mix(h ^ (sig[(n * BANDS + band) * ROWS + r] ?? 0));
      const bucket = buckets.get(h);
      if (bucket) bucket.push(n);
      else buckets.set(h, [n]);
    });
    for (const bucket of buckets.values()) {
      if (bucket.length > MAX_BUCKET) continue;
      for (let x = 0; x < bucket.length; x++) {
        for (let y = x + 1; y < bucket.length; y++) {
          const key = (bucket[x] ?? 0) * units.length + (bucket[y] ?? 0);
          const a = units[bucket[x] ?? 0];
          const b = units[bucket[y] ?? 0];
          if (seen.has(key) || !a || !b) continue;
          seen.add(key);
          pairs.push([a, b]);
        }
      }
    }
  }
  return pairs;
}

function overlap(a: Occ, b: Occ): boolean {
  return a.file === b.file && a.tokenStart < b.tokenEnd && b.tokenStart < a.tokenEnd;
}

type Match = { share: number; core: number };

type Step = { i: number; j: number; follows: boolean };

/** One longest common subsequence of two sequences of lengths n and m under `same`, each step marking whether it follows the previous one without a gap. */
function lcs(n: number, m: number, same: (i: number, j: number) => boolean): Step[] {
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) table[i * width + j] = same(i - 1, j - 1) ? at(i - 1, j - 1) + 1 : Math.max(at(i - 1, j), at(i, j - 1));
  }
  const steps: Step[] = [];
  let follows = true;
  for (let i = n, j = m; i > 0 && j > 0; ) {
    if (same(i - 1, j - 1) && at(i, j) === at(i - 1, j - 1) + 1) {
      steps.push({ i: i - 1, j: j - 1, follows });
      follows = true;
      i--;
      j--;
    } else {
      follows = false;
      if (at(i - 1, j) >= at(i, j - 1)) i--;
      else j--;
    }
  }
  return steps;
}

/**
 * The one-to-one renaming of local names that lines up the most occurrences, from `counts` of how often each name
 * lined up with each other: a maximum-weight matching found by the Hungarian method, so a renaming that lines up a
 * few more times can't block two that together line up more.
 */
function bestRenaming(counts: Map<string, Map<string, number>>): Map<string, string> {
  const froms = [...counts.keys()];
  const tos = [...new Set([...counts.values()].flatMap((row) => [...row.keys()]))];
  const size = Math.max(froms.length, tos.length);
  const weight = (r: number, c: number): number => counts.get(froms[r - 1] ?? '')?.get(tos[c - 1] ?? '') ?? 0;
  // Rows and columns count from 1; column 0 and row 0 stand for none. owner[c] is the row matched to column c.
  const rowPotential = new Float64Array(size + 1);
  const colPotential = new Float64Array(size + 1);
  const owner = new Int32Array(size + 1);
  const way = new Int32Array(size + 1);
  for (let r = 1; r <= size; r++) {
    owner[0] = r;
    let col = 0;
    const slack = new Float64Array(size + 1).fill(Infinity);
    const used = new Uint8Array(size + 1);
    do {
      used[col] = 1;
      const row = owner[col] ?? 0;
      let delta = Infinity;
      let next = 0;
      for (let c = 1; c <= size; c++) {
        if (used[c]) continue;
        const cost = -weight(row, c) - (rowPotential[row] ?? 0) - (colPotential[c] ?? 0);
        if (cost < (slack[c] ?? Infinity)) {
          slack[c] = cost;
          way[c] = col;
        }
        if ((slack[c] ?? Infinity) < delta) {
          delta = slack[c] ?? Infinity;
          next = c;
        }
      }
      for (let c = 0; c <= size; c++) {
        if (used[c]) {
          rowPotential[owner[c] ?? 0] = (rowPotential[owner[c] ?? 0] ?? 0) + delta;
          colPotential[c] = (colPotential[c] ?? 0) - delta;
        } else slack[c] = (slack[c] ?? 0) - delta;
      }
      col = next;
    } while (owner[col] !== 0);
    do {
      const prev = way[col] ?? 0;
      owner[col] = owner[prev] ?? 0;
      col = prev;
    } while (col !== 0);
  }
  const renaming = new Map<string, string>();
  for (let c = 1; c <= size; c++) {
    const r = owner[c] ?? 0;
    const from = froms[r - 1];
    const to = tos[c - 1];
    if (from !== undefined && to !== undefined && weight(r, c) > 0) renaming.set(from, to);
  }
  return renaming;
}

/**
 * How two stretches' content tokens line up in order: `share`, the matched share of the longer one, and `core`, the
 * longest run matched without a gap. Names, values and on-screen text match exactly, and local names match when one
 * consistent renaming maps them.
 */
function align(scans: FileScan[], content: Content[], a: Occ, b: Occ): Match {
  const none = { share: 0, core: 0 };
  const A = content[a.file];
  const B = content[b.file];
  if (!A || !B || overlap(a, b)) return none;
  const { from: aFrom, to: aTo } = bounds(content, a);
  const { from: bFrom, to: bTo } = bounds(content, b);
  const n = aTo - aFrom;
  const m = bTo - bFrom;
  const longer = Math.max(n, m);
  if (Math.min(n, m) < MIN_SUPPORT * longer || longer > MAX_CONTENT || longer === 0) return none;
  const aCodes = A.codes.subarray(aFrom, aTo);
  const bCodes = B.codes.subarray(bFrom, bTo);
  // A first alignment lets any local name match any other, and counts how often each pair of names lines up. The
  // second can only match fewer, so a pair this one already rules out stops here.
  const loose = lcs(n, m, (i, j) => aCodes[i] === bCodes[j]);
  if (loose.length < MIN_SUPPORT * longer) return none;
  const localNames = (scan: FileScan | undefined, c: Content, from: number, length: number): (string | undefined)[] =>
    Array.from({ length }, (_, k) => {
      const token = c.tokens[from + k] ?? 0;
      // A name spelled with escapes, such as \u0069tem, is the name it stands for.
      return scan?.kinds[token] === LOCAL ? tokenText(scan, token).replace(/\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/gi, (_, long?: string, short?: string) => String.fromCodePoint(parseInt(long ?? short ?? '', 16))) : undefined;
    });
  const aNames = localNames(scans[a.file], A, aFrom, n);
  const bNames = localNames(scans[b.file], B, bFrom, m);
  const counts = new Map<string, Map<string, number>>();
  for (const { i, j } of loose) {
    const from = aNames[i];
    const to = bNames[j];
    if (from === undefined || to === undefined) continue;
    const row = counts.get(from) ?? new Map<string, number>();
    row.set(to, (row.get(to) ?? 0) + 1);
    counts.set(from, row);
  }
  // The second aligns the pair again with local names matching only under the best renaming those counts allow.
  const renaming = bestRenaming(counts);
  const steps = lcs(n, m, (i, j) => aCodes[i] === bCodes[j] && (aCodes[i] !== 0 || renaming.get(aNames[i] ?? '') === bNames[j]));
  let run = 0;
  let core = 0;
  for (const step of steps) {
    run = step.follows ? run + 1 : 1;
    core = Math.max(core, run);
  }
  return { share: steps.length / longer, core };
}

function extend(a: Occ, b: Occ): Occ {
  return {
    ...a,
    first: Math.min(a.first, b.first),
    last: Math.max(a.last, b.last),
    tokenStart: Math.min(a.tokenStart, b.tokenStart),
    tokenEnd: Math.max(a.tokenEnd, b.tokenEnd),
  };
}

/** Joins pairs whose stretches overlap on both sides into one pair per copied stretch, never into a pair whose two sides overlap. */
function join(content: Content[], pairs: [Occ, Occ][]): [Occ, Occ][] {
  const byLists = new Map<string, [Occ, Occ][]>();
  for (const [x, y] of pairs) {
    const [a, b] = x.file < y.file || (x.file === y.file && (x.list < y.list || (x.list === y.list && x.first < y.first))) ? [x, y] : [y, x];
    const key = `${a.file}:${a.list}:${b.file}:${b.list}`;
    const bucket = byLists.get(key);
    if (bucket) bucket.push([a, b]);
    else byLists.set(key, [[a, b]]);
  }
  const joined: [Occ, Occ][] = [];
  for (const bucket of byLists.values()) {
    bucket.sort((p, q) => p[0].first - q[0].first || p[1].first - q[1].first);
    let current: [Occ, Occ] | undefined;
    for (const [a, b] of bucket) {
      if (current && overlap(a, current[0]) && overlap(b, current[1])) {
        const next: [Occ, Occ] = [extend(current[0], a), extend(current[1], b)];
        if (!overlap(next[0], next[1]) && Math.max(contentSize(content, next[0]), contentSize(content, next[1])) <= MAX_CONTENT) {
          current = next;
          continue;
        }
      }
      if (current) joined.push(current);
      current = [a, b];
    }
    if (current) joined.push(current);
  }
  return joined;
}

/** One number per list of one file; no file has anywhere near 2^20 lists. */
function listKey({ file, list }: Pick<Occ, 'file' | 'list'>): number {
  return file * 2 ** 20 + list;
}

type Similar = { pairs: [Occ, Occ][]; isSimilar: (a: Occ, b: Occ) => boolean };

/**
 * Stretches that share at least MIN_SUPPORT of their content in order, found the way Deslop finds them: MinHash and
 * LSH over every window pick candidate pairs, an alignment checks each one, and checked pairs that overlap join.
 * `isSimilar` runs the same check on any two stretches. Pairs that no chain of similar pairs links to a file `touching`
 * accepts are left out, since they can't join a group that reaches one.
 */
export function findSimilar(scans: FileScan[], touching: (path: string) => boolean): Similar {
  const content = contentOf(scans);
  const units = scans.flatMap((scan, file) =>
    scan.windows.flatMap(({ norm: _norm, ...window }) => {
      const unit = { file, ...window };
      const size = contentSize(content, unit);
      return size >= SHINGLE && size <= MAX_CONTENT ? [unit] : [];
    }),
  );
  const checked = new Map<string, Match>();
  const match = (a: Occ, b: Occ): Match => {
    const key = [a, b].map((o) => `${o.file}:${o.tokenStart}:${o.tokenEnd}`).join('|');
    let found = checked.get(key);
    if (found === undefined) {
      found = align(scans, content, a, b);
      checked.set(key, found);
    }
    return found;
  };
  const isSimilar = (a: Occ, b: Occ): boolean => {
    const { share, core } = match(a, b);
    return share >= MIN_SUPPORT && core >= MIN_CORE;
  };
  const reached = new Set(scans.flatMap((scan, file) => (touching(scan.path) ? scan.windows.map(({ list }) => listKey({ file, list })) : [])));
  const found = candidates(units, signatures(content, units));
  const aligned = new Set<[Occ, Occ]>();
  for (let left = found, before = -1; before !== reached.size; ) {
    before = reached.size;
    left = left.filter((pair) => {
      const [a, b] = pair;
      if (!reached.has(listKey(a)) && !reached.has(listKey(b))) return true;
      if (match(a, b).share >= MIN_SUPPORT) {
        aligned.add(pair);
        reached.add(listKey(a)).add(listKey(b));
      }
      return false;
    });
  }
  const pairs = found.filter((pair) => aligned.has(pair));
  return { pairs: join(content, pairs).filter(([a, b]) => isSimilar(a, b)), isSimilar };
}
