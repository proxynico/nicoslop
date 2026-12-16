import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIPPED = /(\.d\.[cm]?ts|\.min\.js)$|(^|\/)(_generated|node_modules)\//;
const TESTS = /(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
// A generated-code banner: one of these phrases in the comments a file opens with, not anywhere near its top.
const GENERATED = /@generated|auto-?generated|do not edit/i;
const LEADING_COMMENTS = /^(?:#![^\n]*)?(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*/;
const MAX_BYTES = 1_000_000;

export type SourceText = { path: string; text: string };

export type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number };

/** One file the change adds or edits. `oldPath` is null for a file the merge base doesn't have. */
export type ChangedPath = { oldPath: string | null; newPath: string };
export type FileChange = ChangedPath & { hunks: Hunk[] };

async function git(root: string, args: string[], stdin?: string): Promise<Buffer> {
  const child = Bun.spawn(['git', '-c', 'core.quotePath=false', ...args], {
    cwd: root,
    stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, errors, exitCode] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`);
  return Buffer.from(out);
}

async function gitText(root: string, args: string[]): Promise<string> {
  return (await git(root, args)).toString();
}

/** The checkout holding `dir`, and the Git folder it shares with its worktrees. */
export async function repoAt(dir: string): Promise<{ root: string; gitDir: string }> {
  const [root = '', gitDir = ''] = (await gitText(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])).trim().split('\n');
  return { root, gitDir };
}

export function isSource(path: string): boolean {
  return SOURCE.test(path) && !SKIPPED.test(path) && !TESTS.test(path);
}

function isScannable(text: string): boolean {
  return text.length <= MAX_BYTES && !GENERATED.test((LEADING_COMMENTS.exec(text)?.[0] ?? '').slice(0, 1000));
}

/** Every path in the working tree that isn't ignored, and which of them Git doesn't track. */
export async function listFiles(root: string): Promise<{ paths: string[]; untracked: string[] }> {
  const entries = (await gitText(root, ['ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard'])).split('\0').filter((entry) => entry !== '');
  return { paths: entries.map((entry) => entry.slice(2)), untracked: entries.flatMap((entry) => (entry.startsWith('?') ? [entry.slice(2)] : [])) };
}

/** The source files among `paths`, as they are on disk. */
export function readSources(root: string, paths: string[]): SourceText[] {
  const files: SourceText[] = [];
  for (const path of [...new Set(paths)].filter(isSource).sort()) {
    let text: string;
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch {
      continue;
    }
    if (isScannable(text)) files.push({ path, text });
  }
  return files;
}

type Blob = { path: string; id: string };

/** The source files committed at `rev`, by path and Git's id for their text. */
export async function blobsAt(root: string, rev: string): Promise<Blob[]> {
  return (await gitText(root, ['ls-tree', '-r', '-z', rev])).split('\0').flatMap((entry) => {
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    const [, type, id] = entry.slice(0, tab).split(' ');
    return type === 'blob' && id && isSource(path) ? [{ path, id }] : [];
  });
}

/** True when `text` is byte for byte what Git stored, which a checkout with converted line endings is not. */
export function isBlob(text: string, { id }: Blob): boolean {
  const bytes = Buffer.from(text);
  return new Bun.CryptoHasher(id.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === id;
}

export async function readBlobs(root: string, blobs: Blob[]): Promise<SourceText[]> {
  if (blobs.length === 0) return [];
  const files: SourceText[] = [];
  const out = await git(root, ['cat-file', '--batch'], blobs.map(({ id }) => id).join('\n') + '\n');
  let offset = 0;
  for (const { path } of blobs) {
    const headerEnd = out.indexOf(0x0a, offset);
    const header = out.subarray(offset, headerEnd).toString();
    const size = Number(header.split(' ')[2]);
    if (!header.includes(' blob ') || !Number.isFinite(size)) throw new Error(`git cat-file: unexpected header for ${path}: ${header}`);
    const text = out.subarray(headerEnd + 1, headerEnd + 1 + size).toString('utf8');
    offset = headerEnd + 1 + size + 1;
    if (isScannable(text)) files.push({ path, text });
  }
  return files;
}

export function byPath(a: SourceText, b: SourceText): number {
  return a.path < b.path ? -1 : 1;
}

/** The remote's default branch, or the first common default-branch name that exists, since a clone can lack `origin/HEAD`. */
export async function defaultBase(root: string): Promise<string> {
  try {
    return (await gitText(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])).trim();
  } catch {
    for (const ref of ['origin/main', 'origin/master', 'main', 'master']) {
      try {
        await gitText(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
        return ref;
      } catch {
        continue;
      }
    }
    throw new Error('no default branch found: pass --base <ref>');
  }
}

export async function mergeBase(root: string, base: string): Promise<string> {
  return (await gitText(root, ['merge-base', 'HEAD', base])).trim();
}

export async function revParse(root: string, rev: string): Promise<string> {
  return (await gitText(root, ['rev-parse', rev])).trim();
}

/** What tracked files in the working tree add or edit since `since`, uncommitted changes included. */
export async function changedPathsSince(root: string, since: string): Promise<ChangedPath[]> {
  const changes: ChangedPath[] = [];
  const fields = (await gitText(root, ['diff', '--name-status', '-z', '--find-renames', '--diff-filter=AMR', since])).split('\0').values();
  for (const status of fields) {
    if (!status) break;
    const path = fields.next().value;
    const newPath = status.startsWith('R') ? fields.next().value : path;
    if (path === undefined || newPath === undefined) throw new Error('incomplete git diff path record');
    changes.push({ oldPath: status === 'A' ? null : path, newPath });
  }
  return changes;
}

export async function lineHunks(root: string, since: string, oldPath: string, newPath: string): Promise<Hunk[]> {
  const patch = await gitText(root, [
    '--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--text', '--unified=0', `${since}:${oldPath}`, '--', newPath,
  ]);
  return [...patch.matchAll(/(?:^|\n)@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/g)].map((hunk) => ({
    oldStart: Number(hunk[1]),
    oldCount: Number(hunk[2] ?? 1),
    newStart: Number(hunk[3]),
    newCount: Number(hunk[4] ?? 1),
  }));
}

/** True when the change added at least half the lines in `startLine..endLine` of the new file: a pasted copy, not an edit to an old one. */
export function mostlyAdded(change: FileChange | undefined, startLine: number, endLine: number): boolean {
  if (!change) return false;
  if (change.oldPath === null) return true;
  let added = 0;
  for (const h of change.hunks) {
    if (h.newCount === 0) continue;
    added += Math.max(0, Math.min(endLine, h.newStart + h.newCount - 1) - Math.max(startLine, h.newStart) + 1);
  }
  return added * 2 >= endLine - startLine + 1;
}

/** True when the change removes, rewrites, or inserts lines inside `startLine..endLine` of the old file. */
export function editsWithin(change: FileChange | undefined, startLine: number, endLine: number): boolean {
  if (!change) return false;
  return change.hunks.some((h) =>
    h.oldCount > 0 ? h.oldStart <= endLine && h.oldStart + h.oldCount - 1 >= startLine : h.oldStart >= startLine && h.oldStart < endLine,
  );
}

/** Where an old line sits in the new file, when the change leaves that line alone. */
export function newLineOf(change: FileChange | undefined, oldLine: number): number {
  if (!change) return oldLine;
  let shift = 0;
  for (const h of change.hunks) {
    const before = h.oldCount > 0 ? h.oldStart + h.oldCount - 1 < oldLine : h.oldStart < oldLine;
    if (before) shift += h.newCount - h.oldCount;
  }
  return oldLine + shift;
}

/** The repository's GitHub web address, when its origin is on GitHub. */
export async function githubUrl(root: string): Promise<string | null> {
  let remote: string;
  try {
    remote = (await gitText(root, ['remote', 'get-url', 'origin'])).trim();
  } catch {
    return null;
  }
  const match = /github\.com[:/]([^/]+)\/(.+?)(\.git)?$/.exec(remote);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}
