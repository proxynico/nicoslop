import { type FileScan, lineOf, tokenText } from './saved';
import { findSimilar, type Occ } from './similar';

export const MIN_LINES = 5;
/** Lines a loosely similar group spans at least: shorter ones were mostly shared idioms, not copies. */
export const MIN_LOOSE_LINES = 8;

type Token = { start: number; end: number; exact: string };
export type Place = { path: string; startLine: number; endLine: number; tokens: Token[] };
export type Kind = 'identical' | 'nearly_identical' | 'loosely_similar';
export type Cluster = { kind: Kind; tokens: number; lines: number; mass: number; places: Place[] };

export function kindName(kind: Kind): string {
  return kind.replaceAll('_', ' ');
}

/** Identical and nearly identical copies set the exit status; a loosely similar one is merged only when that is simpler. */
export function isLoose(cluster: Cluster): boolean {
  return cluster.kind === 'loosely_similar';
}

/** Windows with the same normalized code, at most one per stretch of a list. */
function matchingWindows(scans: FileScan[]): Occ[][] {
  const byHash = new Map<bigint | number, Occ[]>();
  scans.forEach((scan, file) => {
    for (const { norm, ...window } of scan.windows) {
      const occs = byHash.get(norm);
      if (occs) occs.push({ file, ...window });
      else byHash.set(norm, [{ file, ...window }]);
    }
  });
  const groups: Occ[][] = [];
  for (const occs of byHash.values()) {
    if (occs.length < 2) continue;
    occs.sort((a, b) => a.file - b.file || a.list - b.list || a.first - b.first);
    const kept: Occ[] = [];
    for (const occ of occs) {
      const prev = kept.at(-1);
      if (prev && prev.file === occ.file && prev.list === occ.list && occ.first <= prev.last) continue;
      kept.push(occ);
    }
    if (kept.length >= 2) groups.push(kept);
  }
  return groups;
}

/** Joins overlapping windows that run along the same lists at the same alignment into one stretch per copy. */
function mergeRuns(groups: Occ[][]): Occ[][] {
  const runs = new Map<string, Occ[][]>();
  for (const group of groups) {
    const base = group[0]?.first ?? 0;
    const key = group.map((occ) => `${occ.file}:${occ.list}:${occ.first - base}`).join(',');
    const bucket = runs.get(key);
    if (bucket) bucket.push(group);
    else runs.set(key, [group]);
  }
  const merged: Occ[][] = [];
  for (const bucket of runs.values()) {
    bucket.sort((a, b) => (a[0]?.first ?? 0) - (b[0]?.first ?? 0));
    let current: Occ[] | undefined;
    for (const group of bucket) {
      const head = group[0];
      const currentHead = current?.[0];
      if (current && head && currentHead && head.first <= currentHead.last + 1) {
        current = current.map((occ, k) => {
          const next = group[k] ?? occ;
          return { ...occ, last: Math.max(occ.last, next.last), tokenEnd: Math.max(occ.tokenEnd, next.tokenEnd) };
        });
        continue;
      }
      if (current) merged.push(current);
      current = group.map((occ) => ({ ...occ }));
    }
    if (current) merged.push(current);
  }
  return merged;
}

function size(occ: Occ): number {
  return occ.tokenEnd - occ.tokenStart;
}

function mass(occs: Occ[]): number {
  return Math.max(...occs.map(size)) * (occs.length - 1);
}

function byMass(clusters: Occ[][]): Occ[][] {
  return [...clusters].sort((a, b) => mass(b) - mass(a));
}

/** Mostly the same stretch of code: at least half of `occ` lies inside `outer`. */
function covers(outer: Occ, occ: Occ): boolean {
  if (outer.file !== occ.file) return false;
  const overlap = Math.min(outer.tokenEnd, occ.tokenEnd) - Math.max(outer.tokenStart, occ.tokenStart);
  return overlap * 2 >= size(occ);
}

/** Drops a cluster when `reported` or a bigger cluster already reports each of its copies. */
function dropCovered(clusters: Occ[][], reported: Occ[][] = []): Occ[][] {
  const kept: Occ[][] = [];
  for (const occs of byMass(clusters)) {
    const isReported = (outer: Occ[]): boolean => occs.every((occ) => outer.some((o) => covers(o, occ)));
    if (!reported.some(isReported) && !kept.some(isReported)) kept.push(occs);
  }
  return kept;
}

/**
 * Loosely similar groups outside the `exact` ones. A copy joins a group only when it spans MIN_LOOSE_LINES itself and
 * matches every copy already in it, because a chain of matches doesn't make its two ends alike.
 */
function looseGroups(scans: FileScan[], exact: Occ[][], touching: (path: string) => boolean): Occ[][] {
  const { pairs, isSimilar } = findSimilar(scans, touching);
  const inExact = (a: Occ, b: Occ): boolean => exact.some((group) => group.some((o) => covers(o, a)) && group.some((o) => covers(o, b)));
  const nodes: Occ[] = [];
  const nodeOf = (occ: Occ): Occ => {
    const found = nodes.find((node) => node.file === occ.file && node.tokenStart === occ.tokenStart && node.tokenEnd === occ.tokenEnd);
    if (found) return found;
    nodes.push(occ);
    return occ;
  };
  const longEnough = (occ: Occ): boolean => {
    const scan = scans[occ.file];
    if (!scan) return false;
    const { startLine, endLine } = linesOf(scan, occ);
    return endLine - startLine + 1 >= MIN_LOOSE_LINES;
  };
  const fits = (occ: Occ, group: Occ[]): boolean =>
    longEnough(occ) && group.every((other) => other !== occ && longEnough(other) && !inExact(occ, other) && isSimilar(occ, other));
  const groups: Occ[][] = [];
  for (const [a, b] of pairs.sort((p, q) => Math.max(size(q[0]), size(q[1])) - Math.max(size(p[0]), size(p[1])))) {
    const u = nodeOf(a);
    const v = nodeOf(b);
    if (u === v || groups.some((group) => group.includes(u) && group.includes(v))) continue;
    const joined = groups.find((group) => (group.includes(u) && fits(v, group)) || (group.includes(v) && fits(u, group)));
    if (joined) joined.push(joined.includes(u) ? v : u);
    else if (fits(v, [u])) groups.push([u, v]);
  }
  return groups;
}

function linesOf(scan: FileScan, occ: Occ): { startLine: number; endLine: number } {
  return { startLine: lineOf(scan, scan.starts[occ.tokenStart] ?? 0), endLine: lineOf(scan, (scan.ends[occ.tokenEnd - 1] ?? 1) - 1) };
}

function place(scan: FileScan, occ: Occ): Place {
  const tokens: Token[] = [];
  for (let i = occ.tokenStart; i < occ.tokenEnd; i++) tokens.push({ start: scan.starts[i] ?? 0, end: scan.ends[i] ?? 0, exact: tokenText(scan, i) });
  return { path: scan.path, ...linesOf(scan, occ), tokens };
}

/**
 * Copy groups: identical and nearly identical ones biggest first, then loosely similar ones biggest first.
 * `keepCovered` keeps a group even when a bigger one already covers each of its copies by half, for a caller that
 * looks at only some lines and would otherwise lose the group that holds them. `loose: false` skips loosely similar
 * groups. `looseTouching` picks the files a loosely similar group must reach; groups that reach none may be missing.
 */
export function findClusters(
  scans: FileScan[],
  { keepCovered = false, loose = true, looseTouching = () => true }: { keepCovered?: boolean; loose?: boolean; looseTouching?: (path: string) => boolean } = {},
): Cluster[] {
  const runs = mergeRuns(matchingWindows(scans));
  const exact = keepCovered ? byMass(runs) : dropCovered(runs);
  const similar = loose ? looseGroups(scans, exact, looseTouching) : [];
  const groups = [...exact.map((occs) => ({ occs, loose: false })), ...(keepCovered ? byMass(similar) : dropCovered(similar, exact)).map((occs) => ({ occs, loose: true }))];
  return groups.flatMap(({ occs, loose }): Cluster[] => {
    const places = occs.flatMap((occ) => {
      const scan = scans[occ.file];
      return scan ? [place(scan, occ)] : [];
    });
    const lines = Math.max(...places.map((p) => p.endLine - p.startLine + 1));
    if (lines < MIN_LINES) return [];
    const texts = new Set(places.map((p) => p.tokens.map((token) => token.exact).join('\u0001')));
    const kind: Kind = loose ? 'loosely_similar' : texts.size === 1 ? 'identical' : 'nearly_identical';
    return [{ kind, tokens: Math.max(...occs.map(size)), lines, mass: mass(occs), places }];
  });
}
