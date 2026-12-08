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
export type FileChange = { oldPath: string | null; newPath: string; hunks: Hunk[] };

export function git(root: string, args: string[], stdin?: string): Buffer {
  const result = Bun.spawnSync(['git', '-c', 'core.quotePath=false', ...args], {
    cwd: root,
    stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
  return result.stdout;
}

function gitText(root: string, args: string[]): string {
  return git(root, args).toString();
}

export function repoRoot(dir: string): string {
  return gitText(dir, ['rev-parse', '--show-toplevel']).trim();
}

function isSource(path: string): boolean {
  return SOURCE.test(path) && !SKIPPED.test(path) && !TESTS.test(path);
}

function isScannable(text: string): boolean {
  return text.length <= MAX_BYTES && !GENERATED.test((LEADING_COMMENTS.exec(text)?.[0] ?? '').slice(0, 1000));
}

/** Source files in the working tree, tracked or untracked but not ignored. */
export function workingTree(root: string): SourceText[] {
  const listed = gitText(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0');
  const files: SourceText[] = [];
  for (const path of [...new Set(listed)].filter(isSource).sort()) {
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

/** Source files as committed at `rev`. */
export function treeAt(root: string, rev: string): SourceText[] {
  const paths = gitText(root, ['ls-tree', '-r', '-z', '--name-only', rev]).split('\0').filter(isSource).sort();
  if (paths.length === 0) return [];
  const out = git(root, ['cat-file', '--batch'], paths.map((path) => `${rev}:${path}\n`).join(''));
  const files: SourceText[] = [];
  let offset = 0;
  for (const path of paths) {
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

/** The remote's default branch, or the first common default-branch name that exists, since a clone can lack `origin/HEAD`. */
export function defaultBase(root: string): string {
  try {
    return gitText(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD']).trim();
  } catch {
    const found = ['origin/main', 'origin/master', 'main', 'master'].find((ref) => {
      try {
        gitText(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
        return true;
      } catch {
        return false;
      }
    });
    if (found) return found;
    throw new Error('no default branch found: pass --base <ref>');
  }
}

export function mergeBase(root: string, base: string): string {
  return gitText(root, ['merge-base', 'HEAD', base]).trim();
}

export function revParse(root: string, rev: string): string {
  return gitText(root, ['rev-parse', rev]).trim();
}

/** What the working tree changes since `since`, uncommitted and untracked files included. */
export function changesSince(root: string, since: string): FileChange[] {
  const diff = gitText(root, [
    'diff', '--raw', '-z', '--patch', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--unified=0', '--find-renames', '--diff-filter=AMR', since,
  ]);
  const patchStart = diff.indexOf('\0\0');
  const changes: FileChange[] = [];
  const records = diff.slice(0, patchStart).split('\0').values();
  for (const header of records) {
    if (!header) break;
    const path = records.next().value;
    const newPath = header.includes(' R') ? records.next().value : path;
    if (path === undefined || newPath === undefined) throw new Error('incomplete git diff path record');
    changes.push({ oldPath: header.endsWith(' A') ? null : path, newPath, hunks: [] });
  }
  const files = changes.values();
  let current: FileChange | undefined;
  for (const line of diff.slice(patchStart + 2).split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = files.next().value;
      if (!current) throw new Error('git diff returned a patch without a path record');
    } else if (current) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        current.hunks.push({
          oldStart: Number(hunk[1]),
          oldCount: hunk[2] === undefined ? 1 : Number(hunk[2]),
          newStart: Number(hunk[3]),
          newCount: hunk[4] === undefined ? 1 : Number(hunk[4]),
        });
      }
    }
  }
  if (!files.next().done) throw new Error('git diff omitted a patch for a path record');
  for (const path of gitText(root, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0')) {
    if (path !== '') changes.push({ oldPath: null, newPath: path, hunks: [] });
  }
  return changes;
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
export function githubUrl(root: string): string | null {
  let remote: string;
  try {
    remote = gitText(root, ['remote', 'get-url', 'origin']).trim();
  } catch {
    return null;
  }
  const match = /github\.com[:/]([^/]+)\/(.+?)(\.git)?$/.exec(remote);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}
