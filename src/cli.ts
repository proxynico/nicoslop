#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Cluster, findClusters, type Place } from './clusters';
import { addedLines, defaultBase, isScannable, repoRoot, sourceFiles, touches } from './git';
import { type FileScan, scanFile } from './scan';

const USAGE = `nicoslop finds copied code in a git repository's TypeScript and JavaScript.

  nicoslop [--base <ref>]   copies the current change adds, against <ref>
                            (default: the remote's default branch)
  nicoslop repo [--limit <n>]
                            the worst copy groups in the whole repo (default 20)

An exact copy is the same code. A renamed copy is the same code with
different local names or values.`;

const MAX_PLACES = 8;

type Command = { kind: 'diff'; base: string | undefined } | { kind: 'repo'; limit: number } | { kind: 'help' };

function parseArgs(args: string[]): Command {
  if (args.includes('-h') || args.includes('--help')) return { kind: 'help' };
  const [first, ...rest] = args;
  const option = (name: string, list: string[]): string | undefined => {
    const index = list.indexOf(name);
    if (index === -1) return undefined;
    const value = list[index + 1];
    if (value === undefined) throw new Error(`${name} needs a value`);
    return value;
  };
  if (first === 'repo') {
    const limit = Number(option('--limit', rest) ?? 20);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number');
    return { kind: 'repo', limit };
  }
  const known = new Set(['--base']);
  const unknown = args.find((arg, i) => arg.startsWith('-') && !known.has(arg) && !known.has(args[i - 1] ?? ''));
  if (unknown) throw new Error(`unknown option ${unknown}`);
  if (first !== undefined && !first.startsWith('-') && first !== 'diff') throw new Error(`unknown command ${first}`);
  return { kind: 'diff', base: option('--base', args) };
}

function scanRepo(root: string): FileScan[] {
  let list = 0;
  const nextList = (): number => list++;
  const scans: FileScan[] = [];
  for (const path of sourceFiles(root)) {
    let text: string;
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch {
      continue;
    }
    if (isScannable(text)) scans.push(scanFile({ path, text, nextList }));
  }
  return scans;
}

function where(place: Place): string {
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

function runDiff(root: string, base: string): string {
  const added = addedLines(root, base);
  if (added.size === 0) return `nicoslop: no changes against ${base}`;
  const scans = scanRepo(root);
  const found = findClusters(scans).flatMap((cluster) => {
    const marked = cluster.places.map((place) => ({ place, isNew: touches(added.get(place.path), place.startLine, place.endLine) }));
    return marked.some((m) => m.isNew) ? [{ cluster, marked: [...marked.filter((m) => m.isNew), ...marked.filter((m) => !m.isNew)] }] : [];
  });
  const scope = `against ${base}, ${plural(scans.length, 'file', 'files')}`;
  if (found.length === 0) return `nicoslop: no copies in this change (${scope})`;
  const lines = [`nicoslop: ${plural(found.length, 'copy', 'copies')} this change adds (${scope})`];
  found.forEach(({ cluster, marked }, index) => {
    lines.push('', describe(cluster, index));
    for (const { place, isNew } of marked.slice(0, MAX_PLACES)) lines.push(`   ${isNew ? 'new' : 'has'}  ${where(place)}`);
    lines.push(...more(cluster.places));
  });
  return lines.join('\n');
}

function runRepo(root: string, limit: number): string {
  const scans = scanRepo(root);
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

function main(): void {
  const command = parseArgs(Bun.argv.slice(2));
  if (command.kind === 'help') {
    console.log(USAGE);
    return;
  }
  const root = repoRoot();
  if (command.kind === 'repo') console.log(runRepo(root, command.limit));
  else console.log(runDiff(root, command.base ?? defaultBase(root)));
}

try {
  main();
} catch (error) {
  console.error(`nicoslop: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
