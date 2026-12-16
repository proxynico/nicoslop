import { deserialize, serialize } from 'bun:jsc';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { version as parserVersion } from 'typescript/package.json';
import type { SourceText } from './git';
import type { scanFile } from './scan';

export const SYNTAX = 0;
export const CONTENT = 1;
export const LOCAL = 2;

export const MIN_TOKENS = 60;
export const MIN_LINES = 5;

/** A stretch of whole items in one list, long enough to compare. `norm` hashes its code with local names and values replaced. */
export type Window = {
  list: number;
  first: number;
  last: number;
  tokenStart: number;
  tokenEnd: number;
  norm: bigint | number;
};

/** What one text holds. Positions count from its start and lists from its first, so every file with that text can use it. */
export type Scan = {
  /** Names declared inside functions and blocks, which a nearly identical copy may rename. */
  locals: ReadonlySet<string>;
  /** Names the file imports or declares at its top level. */
  topLevel: ReadonlySet<string>;
  starts: Uint32Array;
  ends: Uint32Array;
  /** Per token: LOCAL for a local name, CONTENT for other names, values and on-screen text, SYNTAX for keywords and punctuation. */
  kinds: Uint8Array;
  /** Per token: 1 inside a calculation or condition. */
  operations: Uint8Array;
  lineStarts: Uint32Array;
  windows: Window[];
};

export type FileScan = SourceText & Scan;

/** One token as written. */
export function tokenText({ text, starts, ends }: FileScan, token: number): string {
  return text.slice(starts[token], ends[token]);
}

/** How many of the `sorted` positions come before `pos`. */
export function countBefore(sorted: Uint32Array, pos: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((sorted[mid] ?? Infinity) < pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function lineOf({ lineStarts }: FileScan, pos: number): number {
  return countBefore(lineStarts, pos + 1);
}

/** The tokens `from` up to `to` that touch these lines, including strings which span a line boundary. */
export function tokensOnLines({ text, starts, ends, lineStarts }: FileScan, start: number, count: number): { from: number; to: number } {
  if (count === 0) return { from: 0, to: 0 };
  const from = lineStarts[start - 1] ?? text.length;
  const to = lineStarts[start - 1 + count] ?? text.length;
  const first = countBefore(starts, from);
  return { from: (ends[first - 1] ?? 0) > from ? first - 1 : first, to: countBefore(starts, to) };
}

export function codeOnLines(scan: FileScan, start: number, count: number): string[] {
  const { from, to } = tokensOnLines(scan, start, count);
  return Array.from({ length: Math.max(0, to - from) }, (_, i) => {
    const token = from + i;
    const exact = tokenText(scan, token);
    // Keep line breaks between tokens since a break after return can change the result.
    return i > 0 && /[\r\n\u2028\u2029]/.test(scan.text.slice(scan.ends[token - 1], scan.starts[token])) ? '\n' + exact : exact;
  });
}

/** Scans `files`, each a pure function of its text, file type and `assumed` names. */
export type Scanner = (files: readonly SourceText[], assumed?: ReadonlySet<string>) => FileScan[];

// A saved scan is good only for the code, parser and Bun that made it.
const SEED = Bun.hash(['scan.ts', 'saved.ts'].map((file) => readFileSync(join(import.meta.dir, file), 'utf8')).join('') + parserVersion + Bun.version);
const SEAL = 8;

// Where the temporary folder is shared, only a folder nobody else can write to holds scans.
const FOLDER = join(tmpdir(), 'nicoslop-scans');

function isPrivate(folder: string): boolean {
  const { uid, mode } = lstatSync(folder);
  return uid === process.getuid?.() && (mode & 0o170077) === 0o040000;
}

function load(path: string): Map<string, Scan> {
  try {
    if (!isPrivate(FOLDER)) return new Map();
    const file = readFileSync(path);
    const body = file.subarray(SEAL);
    return file.readBigUInt64LE() === Bun.hash(body, SEED) ? deserialize(body) : new Map();
  } catch {
    return new Map();
  }
}

function save(path: string, scans: Map<string, Scan>): void {
  const body = serialize(scans, { binaryType: 'nodebuffer' });
  const seal = Buffer.alloc(SEAL);
  seal.writeBigUInt64LE(BigInt(Bun.hash(body, SEED)));
  const draft = `${path}.${process.pid}`;
  try {
    mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
    if (!isPrivate(FOLDER)) return;
    writeFileSync(draft, Buffer.concat([seal, body]), { mode: 0o600 });
    renameSync(draft, path);
  } catch {
    // Saving only speeds up the next run; this one already has its scans.
  }
}

/** The module that parses. It brings in TypeScript, so it loads on first use. */
export function loadParser(): { scanFile: typeof scanFile } {
  return require('./scan');
}

/**
 * Runs `work` with a scanner that reuses the scans earlier runs in this repository and its worktrees saved, then saves
 * any new ones. The TypeScript parser loads only when a text has no saved scan.
 */
export async function withScanner<T>(gitDir: string, work: (scan: Scanner) => T | Promise<T>): Promise<T> {
  const path = join(FOLDER, Bun.hash(gitDir).toString(36));
  const saved = load(path);
  const used = new Map<string, Scan>();
  let grew = false;
  const result = await work((files, assumed) =>
    files.map((file) => {
      if (assumed) return { ...file, ...loadParser().scanFile(file, assumed) };
      const key = `${file.path.slice(file.path.lastIndexOf('.'))}:${Bun.hash(file.text)}`;
      let scan = used.get(key) ?? saved.get(key);
      if (!scan) {
        scan = loadParser().scanFile(file, new Set());
        grew = true;
      }
      used.set(key, scan);
      return { ...file, ...scan };
    }),
  );
  if (grew) {
    // Scans this run didn't need stay for other branches, newest first, up to as many again as it used.
    const others = [...saved].filter(([key]) => !used.has(key)).slice(0, used.size);
    save(path, new Map([...used, ...others]));
  }
  return result;
}

/**
 * Which names a draft uses without declaring count as local: `none`; `likely`, those more of the repo's files
 * declare as a local than import or declare at their top level; or `all`, every name any file declares as a local.
 */
export type Assume = 'none' | 'likely' | 'all';

/**
 * Scans the repo's files, then drafts of code that may not run on their own. A fragment cut from a function uses
 * names it doesn't declare, and each draft says which of them count as local, so the caller can scan one draft
 * under each choice and keep every match.
 */
export function scanWithDrafts(scan: Scanner, files: readonly SourceText[], drafts: readonly (SourceText & { assume: Assume })[]): FileScan[] {
  const scans = scan(files);
  if (drafts.length === 0) return scans;
  const count = (names: (scan: FileScan) => ReadonlySet<string>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const scan of scans) for (const name of names(scan)) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  const top = count((scan) => scan.topLevel);
  const locals = count((scan) => scan.locals);
  const assumed: Record<Assume, ReadonlySet<string>> = {
    none: new Set(),
    likely: new Set([...locals].filter(([name, n]) => n > (top.get(name) ?? 0)).map(([name]) => name)),
    all: new Set(locals.keys()),
  };
  return [...scans, ...drafts.flatMap(({ path, text, assume }) => scan([{ path, text }], assumed[assume]))];
}
