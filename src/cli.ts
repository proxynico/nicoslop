#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { type Cluster, findClusters, isLoose, kindName, MIN_LINES, MIN_LOOSE_LINES, type Place } from './clusters';
import {
  blobsAt,
  byPath,
  type ChangedPath,
  changedPathsSince,
  defaultBase,
  editsWithin,
  type FileChange,
  githubUrl,
  isBlob,
  isSource,
  lineHunks,
  listFiles,
  mergeBase,
  mostlyAdded,
  newLineOf,
  readBlobs,
  readSources,
  repoAt,
  revParse,
  type SourceText,
} from './git';
import { renderPage, type RepoReport } from './page';
import { type Assume, type FileScan, lineOf, loadParser, type Scanner, scanWithDrafts, withScanner } from './saved';

const USAGE = `nicoslop finds copied code in a git repository's TypeScript and JavaScript.

  nicoslop [--base <ref>]   copies the current change adds, and copy groups it
                            edits in only some places, against <ref>
                            (default: the remote's default branch)
  nicoslop like <file>[:<from>-<to>]
                            code in this repo that the file, or those lines of
                            it, repeats: check new code before writing it. The
                            file can be a draft outside the repo, or - for
                            TypeScript (TSX) on stdin
  nicoslop repo [--limit <n>]
                            the worst copy groups in the working tree (default 20)
  nicoslop page [<repo>...] [--out <file>]
                            one HTML page of every copy group on each repo's
                            default branch (default: this repo)

  --json                    print the check, like or repo result as JSON
  -C <dir>                  first, before the command: run as if started in
                            <dir>. Bun reads bunfig.toml and .env from where it
                            starts, so start it elsewhere for code you don't trust

An identical copy is the same code. A nearly identical copy is the same code
with different local names or values. A loosely similar copy shares at least
half its names, values and text in order, with edits between; merge it only
when the merged code is simpler. The check and like exit with 1 when they find
identical or nearly identical copies to act on, and with 2 on an error.`;

type Command =
  | { kind: 'diff'; base: string | undefined; json: boolean }
  | { kind: 'repo'; limit: number; json: boolean }
  | { kind: 'like'; target: string; json: boolean }
  | { kind: 'page'; repos: string[]; out: string | undefined }
  | { kind: 'help' };

function parseArgs(args: string[]): Command {
  if (args.includes('-h') || args.includes('--help')) return { kind: 'help' };
  const [first, ...rest] = args;
  const options = (list: string[], allowed: string[]): { values: Map<string, string>; positional: string[]; json: boolean } => {
    const values = new Map<string, string>();
    const positional: string[] = [];
    let json = false;
    for (let i = 0; i < list.length; i++) {
      const arg = list[i] ?? '';
      if (!arg.startsWith('-') || arg === '-') {
        positional.push(arg);
        continue;
      }
      if (arg === '--json' && first !== 'page') {
        json = true;
        continue;
      }
      if (!allowed.includes(arg)) throw new Error(`unknown option ${arg}`);
      const value = list[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      values.set(arg, value);
      i++;
    }
    return { values, positional, json };
  };
  if (first === 'repo') {
    const { values, positional, json } = options(rest, ['--limit']);
    if (positional.length > 0) throw new Error(`unexpected ${positional[0]}`);
    const limit = Number(values.get('--limit') ?? 20);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number');
    return { kind: 'repo', limit, json };
  }
  if (first === 'like') {
    const { positional, json } = options(rest, []);
    const [target, extra] = positional;
    if (target === undefined) throw new Error('like needs a file, a file:<from>-<to> range, or - for stdin');
    if (extra !== undefined) throw new Error(`unexpected ${extra}`);
    return { kind: 'like', target, json };
  }
  if (first === 'page') {
    const { values, positional } = options(rest, ['--out']);
    return { kind: 'page', repos: positional.length > 0 ? positional : ['.'], out: values.get('--out') };
  }
  const { values, positional, json } = options(first === 'diff' ? rest : args, ['--base']);
  if (positional.length > 0) throw new Error(`unknown command ${positional[0]}`);
  return { kind: 'diff', base: values.get('--base'), json };
}

type Span = { path: string; startLine: number; endLine: number };

/** What a command prints, as text or JSON, and whether it found copies to act on. */
type Report = { text: string; json: object; found: boolean };

function where(place: Span): string {
  return `${place.path}:${place.startLine}-${place.endLine}`;
}

function span({ path, startLine, endLine }: Span): Span {
  return { path, startLine, endLine };
}

function describe({ kind, lines }: Pick<Cluster, 'kind' | 'lines'>, places: number, index: number): string {
  return `${index + 1}. ${kindName(kind)} copy, ${lines} lines, ${places} places`;
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

const LOOSE_HEADING = 'Loosely similar copies: merge one only when the merged code is simpler than the copies.';

/** Appends identical and nearly identical items under `heading`, then loosely similar ones under their own heading. */
function appendByKind<T extends { cluster: Cluster }>(lines: string[], items: T[], heading: string | null, entry: (item: T, index: number) => string[]): void {
  for (const loose of [false, true]) {
    const part = items.filter((item) => isLoose(item.cluster) === loose);
    if (part.length === 0) continue;
    const title = loose ? LOOSE_HEADING : heading;
    if (title !== null) lines.push('', title);
    part.forEach((item, index) => lines.push('', ...entry(item, index)));
  }
}

type Row = Span & { edited: boolean };

/** Git processes that read line changes side by side, so a huge branch stays inside a shell's open-file limit. */
const GIT_AT_ONCE = 8;

/**
 * Copy groups at the merge base, `before`, that the change edits in some places and leaves alone in others. A copy whose
 * file the change deletes is left out, and `lines` counts only the rows that remain, so the group's numbers match its list.
 */
function editedInPart(before: Cluster[], newPathOf: Map<string, string>, scannedPaths: Set<string>, changes: Map<string, FileChange>): { cluster: Cluster; lines: number; rows: Row[] }[] {
  return before.flatMap((cluster) => {
    const rows = cluster.places.flatMap((place): Row[] => {
      const path = newPathOf.get(place.path) ?? place.path;
      if (!scannedPaths.has(path)) return [];
      const change = newPathOf.has(place.path) ? changes.get(path) : undefined;
      const edited = editsWithin(change, place.startLine, place.endLine);
      const startLine = newLineOf(change, place.startLine);
      const endLine = Math.max(startLine, newLineOf(change, place.endLine));
      return [{ path, startLine, endLine, edited }];
    });
    const edited = rows.filter((r) => r.edited);
    const untouched = rows.filter((r) => !r.edited);
    const lines = Math.max(...rows.map((r) => r.endLine - r.startLine + 1));
    return edited.length > 0 && untouched.length > 0 ? [{ cluster, lines, rows: [...edited, ...untouched] }] : [];
  });
}

async function runDiff(scan: Scanner, root: string, base: string, since: string): Promise<Report> {
  const [{ paths: listed, untracked }, edits, blobs] = await Promise.all([listFiles(root), changedPathsSince(root, since), blobsAt(root, since)]);
  const paths = [...edits, ...untracked.map((newPath): ChangedPath => ({ oldPath: null, newPath }))];
  if (!paths.some((p) => isSource(p.newPath))) return { text: `nicoslop: no code changes against ${base}`, json: { base, files: 0, added: [], partial: [], loose: [] }, found: false };
  const tree = readSources(root, listed);
  const scannedPaths = new Set(tree.map((file) => file.path));
  const newPathOf = new Map(paths.flatMap((p) => (p.oldPath === null ? [] : [[p.oldPath, p.newPath] as const])));
  // A file still as committed gives its own old text, and Git reads the rest while the working tree is scanned.
  const oldBlobs = [...newPathOf.values()].some((path) => scannedPaths.has(path)) ? blobs : [];
  const textAt = new Map(tree.map((file) => [file.path, file.text]));
  const kept = new Set(oldBlobs.filter((blob) => !newPathOf.has(blob.path) && isBlob(textAt.get(blob.path) ?? '', blob)).map((blob) => blob.path));
  const replaced = readBlobs(root, oldBlobs.filter(({ path }) => !kept.has(path)));
  const scans = scan(tree);
  const old = [...tree.filter(({ path }) => kept.has(path)), ...(await replaced)].sort(byPath);
  const byNew = new Map(paths.map((p) => [p.newPath, p]));
  const clusters = findClusters(scans, { looseTouching: (path) => byNew.has(path) });
  const before = findClusters(scan(old), { loose: false });
  // Git's line changes are read only for the files a copy group reaches.
  const pathsIn = (groups: Cluster[]): string[] => groups.flatMap((cluster) => cluster.places.map((place) => place.path));
  const reached = new Set([...pathsIn(clusters), ...pathsIn(before).map((path) => newPathOf.get(path) ?? path)]);
  const changes = new Map<string, FileChange>();
  const toRead = [...byNew.values()].filter(({ newPath }) => reached.has(newPath)).values();
  const read = async (): Promise<void> => {
    for (const { oldPath, newPath } of toRead) {
      const hunks = oldPath !== null && scannedPaths.has(newPath) ? await lineHunks(root, since, oldPath, newPath) : [];
      changes.set(newPath, { oldPath, newPath, hunks });
    }
  };
  await Promise.all(Array.from({ length: GIT_AT_ONCE }, read));
  const added = clusters.flatMap((cluster) => {
    const marked = cluster.places.map((place) => ({ place, isNew: mostlyAdded(changes.get(place.path), place.startLine, place.endLine) }));
    return marked.some((m) => m.isNew) ? [{ cluster, marked: [...marked.filter((m) => m.isNew), ...marked.filter((m) => !m.isNew)] }] : [];
  });
  const partial = editedInPart(before, newPathOf, scannedPaths, changes);
  const entries = (loose: boolean): object[] =>
    added
      .filter(({ cluster }) => isLoose(cluster) === loose)
      .map(({ cluster, marked }) => ({
        kind: cluster.kind,
        lines: cluster.lines,
        places: marked.map(({ place, isNew }) => ({ ...span(place), new: isNew })),
      }));
  const json = {
    base,
    files: scans.length,
    added: entries(false),
    partial: partial.map(({ cluster, lines, rows }) => ({ kind: cluster.kind, lines, places: rows })),
    loose: entries(true),
  };
  const found = added.some(({ cluster }) => !isLoose(cluster)) || partial.length > 0;
  const scope = `against ${base}, ${plural(scans.length, 'file', 'files')}`;
  if (added.length === 0 && partial.length === 0) return { text: `nicoslop: no copies in this change (${scope})`, json, found };
  const lines = [`nicoslop: ${scope}`];
  const addedEntry = ({ cluster, marked }: (typeof added)[number], index: number): string[] => [
    describe(cluster, marked.length, index),
    ...marked.map(({ place, isNew }) => `   ${isNew ? 'new' : 'has'}  ${where(place)}`),
  ];
  const adds = added.filter(({ cluster }) => !isLoose(cluster));
  appendByKind(lines, adds, `${plural(adds.length, 'copy', 'copies')} this change adds. Reuse or merge each one:`, addedEntry);
  if (partial.length > 0) {
    lines.push('', `${plural(partial.length, 'copy group', 'copy groups')} this change edits in only some places. Update the others the same way, or merge them:`);
    partial.forEach(({ cluster, lines: count, rows }, index) => {
      lines.push('', describe({ kind: cluster.kind, lines: count }, rows.length, index));
      for (const row of rows) lines.push(`   ${row.edited ? 'edited   ' : 'unchanged'}  ${where(row)}`);
    });
  }
  appendByKind(lines, added.filter(({ cluster }) => isLoose(cluster)), null, addedEntry);
  return { text: lines.join('\n'), json, found };
}

async function runRepo(scan: Scanner, root: string, limit: number): Promise<Report> {
  const scans = scan(readSources(root, (await listFiles(root)).paths));
  const clusters = findClusters(scans);
  const count = (kind: Cluster['kind']): number => clusters.filter((c) => c.kind === kind).length;
  const json = {
    files: scans.length,
    groups: clusters.length,
    worst: clusters.slice(0, limit).map((c) => ({ kind: c.kind, lines: c.lines, places: c.places.map(span) })),
  };
  const header = `nicoslop: ${plural(clusters.length, 'copy group', 'copy groups')} in ${plural(scans.length, 'file', 'files')} (${count('identical')} identical, ${count('nearly_identical')} nearly identical, ${count('loosely_similar')} loosely similar)`;
  if (clusters.length === 0) return { text: header, json, found: false };
  const lines = [`${header}; worst ${Math.min(limit, clusters.length)}:`];
  appendByKind(
    lines,
    clusters.slice(0, limit).map((cluster) => ({ cluster })),
    null,
    ({ cluster }, index) => [describe(cluster, cluster.places.length, index), ...cluster.places.map((place) => `   ${where(place)}`)],
  );
  return { text: lines.join('\n'), json, found: false };
}

/** `file`, `file:12` or `file:12-40`. */
function parseTarget(target: string): { file: string; from: number | null; to: number | null } {
  if (target === '-' || (existsSync(target) && statSync(target).isFile())) return { file: target, from: null, to: null };
  const match = /^(.+?):(\d+)(?:-(\d+))?$/.exec(target);
  if (!match) return { file: target, from: null, to: null };
  const from = Number(match[2]);
  const to = Number(match[3] ?? match[2]);
  if (from < 1 || to < from) throw new Error(`${target} has no lines: give <from>-<to> with <from> at most <to>`);
  return { file: match[1] ?? target, from, to };
}


/**
 * Code in the repo that a file, a range of its lines, or a draft repeats. A draft is scanned as written, inside a
 * function and inside an object literal, so top-level code, a function body's statements and a fragment of
 * properties each parse the way the repo's copy does.
 */
async function runLike(scan: Scanner, root: string, target: string): Promise<Report> {
  const { file, from, to } = parseTarget(target);
  const tree = readSources(root, (await listFiles(root)).paths);
  const rel = file === '-' ? null : relative(realpathSync(root), realpathSync(resolve(file)));
  const inRepo = rel !== null && tree.some((f) => f.path === rel);
  const label = inRepo ? rel : file === '-' ? '(stdin)' : file;
  let drafts: (SourceText & { assume: Assume })[] = [];
  const ours = new Set<string>();
  const draftText = new Map<string, { from: number; to: number }>();
  if (inRepo) ours.add(rel);
  else {
    const text = readFileSync(file === '-' ? 0 : resolve(file), 'utf8');
    const name = file === '-' ? 'stdin.tsx' : basename(file);
    const wraps = [
      { how: 'as written', before: '', after: '' },
      { how: 'in a function', before: 'function nicoslop$draft() {', after: '\n}' },
      { how: 'in an object', before: 'const nicoslop$draft = {', after: '\n};' },
    ];
    const assumes: Assume[] = ['none', 'likely', 'all'];
    drafts = wraps.flatMap(({ how, before, after }) =>
      assumes.map((assume) => {
        const path = `(draft ${how}, ${assume} local)/${name}`;
        draftText.set(path, { from: before.length, to: before.length + text.length });
        return { path, text: before + text + after, assume };
      }),
    );
    for (const f of drafts) ours.add(f.path);
  }
  const query = (path: string): Span => ({ path, startLine: from ?? 1, endLine: to ?? Number.MAX_SAFE_INTEGER });

  const scans = scanWithDrafts(scan, tree, drafts);
  const scanOf = new Map(scans.map((scan) => [scan.path, scan]));
  // A draft read in a function or an object is wrapped in code it doesn't have; only the draft's own tokens count.
  const own = (place: Place): Place['tokens'] => {
    const range = draftText.get(place.path);
    return range ? place.tokens.filter((token) => token.start >= range.from && token.end <= range.to) : place.tokens;
  };
  const shown = (place: Place): Span[] => {
    const scan = scanOf.get(place.path);
    if (!draftText.has(place.path) || !scan) return [{ ...span(place), path: ours.has(place.path) ? label : place.path }];
    const tokens = own(place);
    const first = tokens[0];
    const last = tokens.at(-1);
    return first && last ? [{ path: label, startLine: lineOf(scan, first.start), endLine: lineOf(scan, last.end - 1) }] : [];
  };
  // A copy is yours when some of its code, not just a comment beside it, sits in the lines asked about.
  const isYours = (place: Place): boolean => {
    const scan = scanOf.get(place.path);
    if (!scan || !ours.has(place.path)) return false;
    const q = query(place.path);
    return own(place).some((token) => lineOf(scan, token.start) <= q.endLine && lineOf(scan, token.end - 1) >= q.startLine);
  };
  const isTheirs = (place: Place): boolean => !ours.has(place.path) || (inRepo && !isYours(place));
  type Reach = { path: string; start: number; end: number };
  const reach = (p: Place): Reach => ({ path: p.path, start: p.tokens[0]?.start ?? 0, end: p.tokens.at(-1)?.end ?? 0 });
  const length = (p: Span): number => p.endLine - p.startLine + 1;
  const matches: { cluster: Cluster; lines: number; yours: Span[]; theirs: Span[]; reaches: Reach[] }[] = [];
  for (const cluster of findClusters(scans, { keepCovered: true })) {
    let mine = cluster.places.filter(isYours);
    let places = cluster.places.filter(isTheirs);
    // A whole file or a wide range can hold every copy: the first is yours and the others repeat it.
    if (inRepo && places.length === 0) {
      const [first, ...rest] = mine.toSorted((a, b) => a.startLine - b.startLine);
      mine = first ? [first] : [];
      places = rest;
    }
    const yours = [...new Map(mine.flatMap(shown).map((p) => [`${p.startLine}-${p.endLine}`, p])).values()].filter(
      (p) => !isLoose(cluster) || length(p) >= MIN_LOOSE_LINES,
    );
    if (yours.length === 0 || places.length === 0) continue;
    // Counted from the lines shown, so a draft's wrapper adds none.
    const lines = Math.max(...[...yours, ...places].map(length));
    if (lines < MIN_LINES) continue;
    // The readings of a draft can find a match again, or a piece of a bigger one. A match is left out only when
    // an earlier one already has every line of yours and the very same code of every repo place.
    const reaches = places.map(reach);
    const inside = (p: Span, list: Span[]): boolean => list.some((q) => q.path === p.path && q.startLine <= p.startLine && p.endLine <= q.endLine);
    const within = (r: Reach, list: Reach[]): boolean => list.some((q) => q.path === r.path && q.start <= r.start && r.end <= q.end);
    if (matches.some((m) => yours.every((p) => inside(p, m.yours)) && reaches.every((r) => within(r, m.reaches)))) continue;
    matches.push({ cluster, lines, yours, theirs: places.map(span), reaches });
  }
  const checkable = (scan: FileScan): boolean =>
    ours.has(scan.path) &&
    scan.windows.some((w) => {
      const startLine = lineOf(scan, scan.starts[w.tokenStart] ?? 0);
      const endLine = lineOf(scan, (scan.ends[w.tokenEnd - 1] ?? 1) - 1);
      const q = query(scan.path);
      return endLine - startLine + 1 >= MIN_LINES && startLine >= q.startLine && endLine <= q.endLine;
    });
  const tooSmall = matches.length === 0 && !scans.some(checkable);
  const json = {
    query: { path: label, startLine: from, endLine: to },
    files: tree.length,
    tooSmall,
    matches: matches.map(({ cluster, lines, yours, theirs }) => ({ kind: cluster.kind, lines, yours, has: theirs })),
  };
  const found = matches.some(({ cluster }) => !isLoose(cluster));
  const scope = plural(tree.length, 'file', 'files');
  if (tooSmall) return { text: `nicoslop: too small to compare (${scope}); it matches stretches of at least 60 tokens and ${MIN_LINES} lines`, json, found };
  if (matches.length === 0) return { text: `nicoslop: nothing in this repo repeats it (${scope})`, json, found };
  const lines = [`nicoslop: ${plural(matches.length, 'stretch', 'stretches')} of it already in this repo (${scope})`];
  appendByKind(lines, matches, 'Reuse or merge each one instead of writing it again:', ({ cluster, lines: count, yours, theirs }, index) => [
    `${index + 1}. ${kindName(cluster.kind)} copy, ${count} lines, ${plural(theirs.length, 'place', 'places')} already`,
    ...yours.map((place) => `   yours  ${where(place)}`),
    ...theirs.map((place) => `   has    ${where(place)}`),
  ]);
  return { text: lines.join('\n'), json, found };
}

async function runPage(dirs: string[], out: string | undefined): Promise<string> {
  const repos: RepoReport[] = [];
  for (const dir of dirs) {
    const { root, gitDir } = await repoAt(resolve(dir));
    const branch = await defaultBase(root);
    const rev = await revParse(root, branch);
    const files = (await readBlobs(root, await blobsAt(root, rev))).sort(byPath);
    const url = await githubUrl(root);
    repos.push({
      name: url ? (url.split('/').pop() ?? basename(root)) : basename(root),
      url,
      branch: branch.replace(/^origin\//, ''),
      rev,
      files: files.length,
      texts: new Map(files.map((f) => [f.path, f.text])),
      clusters: await withScanner(gitDir, (scan) => findClusters(scan(files))),
    });
  }
  const path = resolve(out ?? join(tmpdir(), 'nicoslop', 'nicoslop-copies.html'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderPage(repos, new Date()));
  return path;
}

function print(report: Report, json: boolean): void {
  console.log(json ? JSON.stringify(report.json, null, 2) : report.text);
  if (report.found) process.exitCode = 1;
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2);
  if (args[0] === '-C') {
    const dir = args[1];
    if (dir === undefined) throw new Error('-C needs a directory');
    process.chdir(dir);
    args.splice(0, 2);
  }
  const command = parseArgs(args);
  const cwd = process.cwd();
  switch (command.kind) {
    case 'help':
      console.log(USAGE);
      return;
    case 'repo': {
      const { root, gitDir } = await repoAt(cwd);
      print(await withScanner(gitDir, (scan) => runRepo(scan, root, command.limit)), command.json);
      return;
    }
    case 'like': {
      const { root, gitDir } = await repoAt(cwd);
      print(await withScanner(gitDir, (scan) => runLike(scan, root, command.target)), command.json);
      return;
    }
    case 'page':
      console.log(await runPage(command.repos, command.out));
      return;
    case 'diff': {
      const chosen = Promise.resolve(command.base ?? defaultBase(cwd));
      const lookups = Promise.all([repoAt(cwd), chosen, chosen.then((base) => mergeBase(cwd, base))]);
      // Nearly every check follows an edit, so the parser loads while Git answers.
      loadParser();
      const [{ root, gitDir }, base, since] = await lookups;
      print(await withScanner(gitDir, (scan) => runDiff(scan, root, base, since)), command.json);
      return;
    }
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(`nicoslop: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
