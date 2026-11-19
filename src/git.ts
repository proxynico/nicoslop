const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIPPED = /(\.d\.[cm]?ts|\.min\.js)$|(^|\/)(_generated|node_modules)\//;
const TESTS = /(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const GENERATED = /@generated|auto-?generated|do not edit/i;
const MAX_BYTES = 1_000_000;

export type AddedLines = { kind: 'all' } | { kind: 'ranges'; ranges: [number, number][] };

export function git(root: string, args: string[]): string {
  const result = Bun.spawnSync(['git', '-c', 'core.quotePath=false', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
  return result.stdout.toString();
}

export function repoRoot(): string {
  return git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
}

export function sourceFiles(root: string): string[] {
  const listed = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0');
  return [...new Set(listed)].filter((path) => SOURCE.test(path) && !SKIPPED.test(path) && !TESTS.test(path)).sort();
}

export function isScannable(text: string): boolean {
  return text.length <= MAX_BYTES && !GENERATED.test(text.slice(0, 1000));
}

export function defaultBase(root: string): string {
  try {
    return git(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD']).trim();
  } catch {
    return 'main';
  }
}

/** Lines the working tree adds since the merge base with `base`, including uncommitted and untracked files. */
export function addedLines(root: string, base: string): Map<string, AddedLines> {
  const mergeBase = git(root, ['merge-base', 'HEAD', base]).trim();
  const added = new Map<string, AddedLines>();
  let current: [number, number][] | undefined;
  for (const line of git(root, ['diff', '--no-color', '--no-ext-diff', '--unified=0', '--diff-filter=AMR', mergeBase]).split('\n')) {
    if (line.startsWith('+++ ')) {
      const path = line.slice(4);
      current = undefined;
      if (path.startsWith('b/')) {
        current = [];
        added.set(path.slice(2), { kind: 'ranges', ranges: current });
      }
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || !current) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count > 0) current.push([start, start + count - 1]);
  }
  for (const path of git(root, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0')) {
    if (path !== '') added.set(path, { kind: 'all' });
  }
  return added;
}

export function touches(added: AddedLines | undefined, startLine: number, endLine: number): boolean {
  if (!added) return false;
  if (added.kind === 'all') return true;
  return added.ranges.some(([start, end]) => start <= endLine && end >= startLine);
}
