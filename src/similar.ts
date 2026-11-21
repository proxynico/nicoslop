import type { FileScan, Window } from './scan';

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
    const at = new Int32Array(scan.tokens.length + 1);
    scan.tokens.forEach((token, i) => {
      at[i] = codes.length;
      if (!token.isContent) return;
      tokens.push(i);
      if (token.norm.kind === 'local') {
        codes.push(0);
        return;
      }
      let id = ids.get(token.exact);
      if (id === undefined) {
        id = ids.size + 1;
        ids.set(token.exact, id);
      }
      codes.push(id);
    });
    at[scan.tokens.length] = codes.length;
    return { codes: Int32Array.from(codes), tokens: Int32Array.from(tokens), at };
  });
}

function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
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
function signatures(content: Content[], units: Occ[]): Uint32Array {
  const hashes = BANDS * ROWS;
  const seeds = Uint32Array.from({ length: hashes }, (_, j) => mix(j + 1));
  const shingles = content.map(({ codes }) =>
    Uint32Array.from({ length: Math.max(0, codes.length - SHINGLE + 1) }, (_, i) => {
      let h = 0;
      for (let k = 0; k < SHINGLE; k++) h = mix(h ^ (codes[i + k] ?? 0));
      return h;
    }),
  );
  const sig = new Uint32Array(units.length * hashes).fill(0xffffffff);
  units.forEach((unit, n) => {
    const own = shingles[unit.file] ?? new Uint32Array();
    const { from, to } = bounds(content, unit);
    for (let i = from; i <= to - SHINGLE; i++) {
      const shingle = own[i] ?? 0;
      for (let j = 0; j < hashes; j++) {
        const value = mix(shingle ^ (seeds[j] ?? 0));
        if (value < (sig[n * hashes + j] ?? 0)) sig[n * hashes + j] = value;
      }
    }
  });
  return sig;
}

/** Unit pairs that share a band. */
function candidates(units: Occ[], sig: Uint32Array): [Occ, Occ][] {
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
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);
  for (let i = 1; i <= n; i++) {
    const code = A.codes[aFrom + i - 1];
    for (let j = 1; j <= m; j++) {
      table[i * width + j] =
        code === B.codes[bFrom + j - 1]
          ? (table[(i - 1) * width + j - 1] ?? 0) + 1
          : Math.max(table[(i - 1) * width + j] ?? 0, table[i * width + j - 1] ?? 0);
    }
  }
  const localName = (scan: FileScan | undefined, c: Content, k: number): string | undefined => {
    const norm = scan?.tokens[c.tokens[k] ?? 0]?.norm;
    return norm?.kind === 'local' ? norm.name : undefined;
  };
  const renames = new Map<string, number>();
  const steps: { rename: string | undefined; follows: boolean }[] = [];
  let follows = true;
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const here = table[i * width + j] ?? 0;
    if (A.codes[aFrom + i - 1] === B.codes[bFrom + j - 1] && here === (table[(i - 1) * width + j - 1] ?? 0) + 1) {
      const from = localName(scans[a.file], A, aFrom + i - 1);
      const to = localName(scans[b.file], B, bFrom + j - 1);
      const rename = from === undefined || to === undefined ? undefined : `${from}\u0000${to}`;
      if (rename !== undefined) renames.set(rename, (renames.get(rename) ?? 0) + 1);
      steps.push({ rename, follows });
      follows = true;
      i--;
      j--;
    } else {
      follows = false;
      if ((table[(i - 1) * width + j] ?? 0) >= (table[i * width + j - 1] ?? 0)) i--;
      else j--;
    }
  }
  const renamedFrom = new Set<string>();
  const renamedTo = new Set<string>();
  const consistent = new Set<string>();
  for (const [pair] of [...renames].sort((x, y) => y[1] - x[1])) {
    const [from = '', to = ''] = pair.split('\u0000');
    if (renamedFrom.has(from) || renamedTo.has(to)) continue;
    renamedFrom.add(from);
    renamedTo.add(to);
    consistent.add(pair);
  }
  let matched = 0;
  let run = 0;
  let core = 0;
  for (const step of steps) {
    const kept = step.rename === undefined || consistent.has(step.rename);
    if (kept) matched++;
    run = kept ? (step.follows ? run + 1 : 1) : 0;
    core = Math.max(core, run);
  }
  return { share: matched / longer, core };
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

type Similar = { pairs: [Occ, Occ][]; isSimilar: (a: Occ, b: Occ) => boolean };

/**
 * Stretches that share at least MIN_SUPPORT of their content in order, found the way Deslop finds them: MinHash and
 * LSH over every window pick candidate pairs, an alignment checks each one, and checked pairs that overlap join.
 * `isSimilar` runs the same check on any two stretches.
 */
export function findSimilar(scans: FileScan[]): Similar {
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
  const pairs = candidates(units, signatures(content, units)).filter(([a, b]) => match(a, b).share >= MIN_SUPPORT);
  return { pairs: join(content, pairs).filter(([a, b]) => isSimilar(a, b)), isSimilar };
}
