import { exactText, type FileScan, lineOf, type Token } from './scan';

export const MIN_LINES = 5;

type Occ = { file: number; list: number; first: number; last: number; tokenStart: number; tokenEnd: number };

export type Place = { path: string; startLine: number; endLine: number; tokens: readonly Token[] };
export type Cluster = { kind: 'identical' | 'nearly_identical'; tokens: number; lines: number; mass: number; places: Place[] };

export function kindName(kind: Cluster['kind']): string {
  return kind.replaceAll('_', ' ');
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
      if (prev && prev.list === occ.list && occ.first <= prev.last) continue;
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
    const key = group.map((occ) => `${occ.list}:${occ.first - base}`).join(',');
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

function mass(occs: Occ[]): number {
  return Math.max(...occs.map((occ) => occ.tokenEnd - occ.tokenStart)) * (occs.length - 1);
}

/** Mostly the same stretch of code: at least half of `occ` lies inside `outer`. */
function covers(outer: Occ, occ: Occ): boolean {
  if (outer.file !== occ.file) return false;
  const overlap = Math.min(outer.tokenEnd, occ.tokenEnd) - Math.max(outer.tokenStart, occ.tokenStart);
  return overlap * 2 >= occ.tokenEnd - occ.tokenStart;
}

/** Drops a cluster when a bigger cluster already reports each of its copies. */
function dropCovered(clusters: Occ[][]): Occ[][] {
  const kept: Occ[][] = [];
  for (const occs of [...clusters].sort((a, b) => mass(b) - mass(a))) {
    const reported = kept.some((outer) => occs.every((occ) => outer.some((o) => covers(o, occ))));
    if (!reported) kept.push(occs);
  }
  return kept;
}

function place(scan: FileScan, occ: Occ): Place {
  const first = scan.tokens[occ.tokenStart];
  const last = scan.tokens[occ.tokenEnd - 1];
  return {
    path: scan.path,
    startLine: lineOf(scan, first?.start ?? 0),
    endLine: lineOf(scan, (last?.end ?? 1) - 1),
    tokens: scan.tokens.slice(occ.tokenStart, occ.tokenEnd),
  };
}

/**
 * Copy groups, biggest first. `keepCovered` keeps a group even when a bigger one already covers each of its copies
 * by half, for a caller that looks at only some lines and would otherwise lose the group that holds them.
 */
export function findClusters(scans: FileScan[], { keepCovered = false } = {}): Cluster[] {
  const clusters: Cluster[] = [];
  const runs = mergeRuns(matchingWindows(scans));
  for (const occs of keepCovered ? [...runs].sort((a, b) => mass(b) - mass(a)) : dropCovered(runs)) {
    const located = occs.flatMap((occ) => {
      const scan = scans[occ.file];
      return scan ? [{ scan, occ }] : [];
    });
    const places = located.map(({ scan, occ }) => place(scan, occ));
    const lines = Math.max(...places.map((p) => p.endLine - p.startLine + 1));
    if (lines < MIN_LINES) continue;
    const texts = new Set(located.map(({ scan, occ }) => exactText(scan.tokens, occ.tokenStart, occ.tokenEnd)));
    const tokens = Math.max(...occs.map((occ) => occ.tokenEnd - occ.tokenStart));
    clusters.push({ kind: texts.size === 1 ? 'identical' : 'nearly_identical', tokens, lines, mass: mass(occs), places });
  }
  return clusters.sort((a, b) => b.mass - a.mass);
}
