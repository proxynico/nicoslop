#!/usr/bin/env bun
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { type Cluster, findClusters, type Place } from './clusters';
import {
  changesSince,
  defaultBase,
  editsWithin,
  type FileChange,
  githubUrl,
  mergeBase,
  mostlyAdded,
  newLineOf,
  repoRoot,
  revParse,
  treeAt,
  workingTree,
} from './git';
import { renderPage, type RepoReport } from './page';
import { scanAll } from './scan';

const USAGE = `nicoslop finds copied code in a git repository's TypeScript and JavaScript.

  nicoslop [--base <ref>]   copies the current change adds, and copy groups it
                            edits in only some places, against <ref>
                            (default: the remote's default branch)
  nicoslop repo [--limit <n>]
                            the worst copy groups in the working tree (default 20)
  nicoslop page [<repo>...] [--out <file>]
                            one HTML page of every copy group on each repo's
                            default branch (default: this repo)

An exact copy is the same code. A renamed copy is the same code with
different local names or values.`;

const MAX_PLACES = 8;

type Command =
  | { kind: 'diff'; base: string | undefined }
  | { kind: 'repo'; limit: number }
  | { kind: 'page'; repos: string[]; out: string | undefined }
  | { kind: 'help' };

function parseArgs(args: string[]): Command {
  if (args.includes('-h') || args.includes('--help')) return { kind: 'help' };
  const [first, ...rest] = args;
  const options = (list: string[], allowed: string[]): { values: Map<string, string>; positional: string[] } => {
    const values = new Map<string, string>();
    const positional: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const arg = list[i] ?? '';
      if (!arg.startsWith('-')) {
        positional.push(arg);
        continue;
      }
      if (!allowed.includes(arg)) throw new Error(`unknown option ${arg}`);
      const value = list[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      values.set(arg, value);
      i++;
    }
    return { values, positional };
  };
  if (first === 'repo') {
    const { values, positional } = options(rest, ['--limit']);
    if (positional.length > 0) throw new Error(`unexpected ${positional[0]}`);
    const limit = Number(values.get('--limit') ?? 20);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number');
    return { kind: 'repo', limit };
  }
  if (first === 'page') {
    const { values, positional } = options(rest, ['--out']);
    return { kind: 'page', repos: positional.length > 0 ? positional : ['.'], out: values.get('--out') };
  }
  const { values, positional } = options(first === 'diff' ? rest : args, ['--base']);
  if (positional.length > 0) throw new Error(`unknown command ${positional[0]}`);
  return { kind: 'diff', base: values.get('--base') };
}

function where(place: { path: string; startLine: number; endLine: number }): string {
  return `${place.path}:${place.startLine}-${place.endLine}`;
}

function describe(cluster: Cluster, index: number): string {
  return `${index + 1}. ${cluster.kind} copy, ${cluster.lines} lines, ${cluster.places.length} places`;
}

function more(places: Place[]): string[] {
  return places.length > MAX_PLACES ? [`   +${places.length - MAX_PLACES} more places`] : [];
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

type Row = { label: string; path: string; startLine: number; endLine: number };

/** Copy groups at the merge base that the change edits in some places and leaves alone in others. */
function editedInPart(root: string, since: string, changes: FileChange[]): { cluster: Cluster; rows: Row[] }[] {
  if (!changes.some((c) => c.oldPath !== null && c.hunks.length > 0)) return [];
  const byOld = new Map(changes.flatMap((c) => (c.oldPath === null ? [] : [[c.oldPath, c] as const])));
  return findClusters(scanAll(treeAt(root, since))).flatMap((cluster) => {
    const rows = cluster.places.flatMap((place): (Row & { edited: boolean })[] => {
      const change = byOld.get(place.path);
      const path = change?.newPath ?? place.path;
      if (!existsSync(join(root, path))) return [];
      const edited = editsWithin(change, place.startLine, place.endLine);
      const startLine = newLineOf(change, place.startLine);
      const endLine = Math.max(startLine, newLineOf(change, place.endLine));
      return [{ label: edited ? 'edited   ' : 'unchanged', edited, path, startLine, endLine }];
    });
    const edited = rows.filter((r) => r.edited);
    const untouched = rows.filter((r) => !r.edited);
    return edited.length > 0 && untouched.length > 0 ? [{ cluster, rows: [...edited, ...untouched] }] : [];
  });
}

function runDiff(root: string, base: string): string {
  const since = mergeBase(root, base);
  const changes = changesSince(root, since);
  if (changes.length === 0) return `nicoslop: no changes against ${base}`;
  const byNew = new Map(changes.map((c) => [c.newPath, c]));
  const scans = scanAll(workingTree(root));
  const added = findClusters(scans).flatMap((cluster) => {
    const marked = cluster.places.map((place) => ({ place, isNew: mostlyAdded(byNew.get(place.path), place.startLine, place.endLine) }));
    return marked.some((m) => m.isNew) ? [{ cluster, marked: [...marked.filter((m) => m.isNew), ...marked.filter((m) => !m.isNew)] }] : [];
  });
  const partial = editedInPart(root, since, changes);
  const scope = `against ${base}, ${plural(scans.length, 'file', 'files')}`;
  if (added.length === 0 && partial.length === 0) return `nicoslop: no copies in this change (${scope})`;
  const lines = [`nicoslop: ${scope}`];
  if (added.length > 0) {
    lines.push('', `${plural(added.length, 'copy', 'copies')} this change adds. Reuse or merge each one:`);
    added.forEach(({ cluster, marked }, index) => {
      lines.push('', describe(cluster, index));
      for (const { place, isNew } of marked.slice(0, MAX_PLACES)) lines.push(`   ${isNew ? 'new' : 'has'}  ${where(place)}`);
      lines.push(...more(cluster.places));
    });
  }
  if (partial.length > 0) {
    lines.push('', `${plural(partial.length, 'copy group', 'copy groups')} this change edits in only some places. Update the others the same way, or merge them:`);
    partial.forEach(({ cluster, rows }, index) => {
      lines.push('', describe(cluster, index));
      for (const row of rows.slice(0, MAX_PLACES)) lines.push(`   ${row.label}  ${where(row)}`);
      lines.push(...more(cluster.places));
    });
  }
  return lines.join('\n');
}

function runRepo(root: string, limit: number): string {
  const scans = scanAll(workingTree(root));
  const clusters = findClusters(scans);
  const exact = clusters.filter((c) => c.kind === 'exact').length;
  const header = `nicoslop: ${plural(clusters.length, 'copy group', 'copy groups')} in ${plural(scans.length, 'file', 'files')} (${exact} exact, ${clusters.length - exact} renamed)`;
  if (clusters.length === 0) return header;
  const lines = [`${header}; worst ${Math.min(limit, clusters.length)}:`];
  clusters.slice(0, limit).forEach((cluster, index) => {
    lines.push('', describe(cluster, index));
    for (const place of cluster.places.slice(0, MAX_PLACES)) lines.push(`   ${where(place)}`);
    lines.push(...more(cluster.places));
  });
  return lines.join('\n');
}

function runPage(dirs: string[], out: string | undefined): string {
  const repos: RepoReport[] = dirs.map((dir) => {
    const root = repoRoot(resolve(dir));
    const branch = defaultBase(root);
    const rev = revParse(root, branch);
    const files = treeAt(root, rev);
    const url = githubUrl(root);
    return {
      name: url ? (url.split('/').pop() ?? basename(root)) : basename(root),
      url,
      branch: branch.replace(/^origin\//, ''),
      rev,
      files: files.length,
      texts: new Map(files.map((f) => [f.path, f.text])),
      clusters: findClusters(scanAll(files)),
    };
  });
  const path = resolve(out ?? join(tmpdir(), 'nicoslop', 'nicoslop-copies.html'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderPage(repos, new Date()));
  return path;
}

function main(): void {
  const command = parseArgs(Bun.argv.slice(2));
  switch (command.kind) {
    case 'help':
      console.log(USAGE);
      return;
    case 'repo':
      console.log(runRepo(repoRoot(process.cwd()), command.limit));
      return;
    case 'page':
      console.log(runPage(command.repos, command.out));
      return;
    case 'diff': {
      const root = repoRoot(process.cwd());
      console.log(runDiff(root, command.base ?? defaultBase(root)));
      return;
    }
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`nicoslop: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
