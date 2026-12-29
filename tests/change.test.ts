import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cli = join(import.meta.dir, '../dist/nicoslop');
const source = [
  'export function total(rows: number[]) {',
  '  const positive = rows.filter(value => value > 0);',
  '  const capped = positive.map(value => Math.min(value, 100));',
  '  const sum = capped.reduce((total, value) => total + value, 0);',
  '  return Math.round(sum / Math.max(capped.length, 1));',
  '}',
].join('\n') + '\n';
const section = `export function Total(rows: Row[]) {
  const labels = rows.filter(r => /[a-z]/.test(r.label))
  const chosen = labels.map(r => r.amount * 2)
  return <section title="Summary">
    <h2>Total</h2>
    <Amount<number> value={chosen.reduce((sum, v) => sum + v, 0)} />
  </section>
}`;

type Span = { path: string; startLine: number; endLine: number };

// Check the ranges against what the reader can actually open, not the merge base.
function checkRanges(root: string, places: Span[]) {
  for (const { path, startLine, endLine } of places) {
    const text = readFileSync(resolve(root, path), 'utf8');
    expect(startLine).toBeGreaterThanOrEqual(1);
    expect(endLine).toBeGreaterThanOrEqual(startLine);
    expect(endLine).toBeLessThanOrEqual(text.trimEnd().split('\n').length);
  }
}

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'nicoslop-change-'));
  const root = join(home, 'repo');
  mkdirSync(root);
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: home, LC_ALL: 'C', GIT_CEILING_DIRECTORIES: home };
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: root, env, stdio: 'pipe' });
  function run(status: number, ...args: string[]) {
    // A stuck scanner can take 8 GB in five seconds.
    const result = Bun.spawnSync([cli, '-C', root, ...args], { env, timeout: 5_000, killSignal: 'SIGKILL' });
    expect(result.exitCode, args.join(' ') + ': ' + result.stderr).toBe(status);
    if (status === 2) {
      expect(result.stdout.toString()).toBe('');
      return result.stderr.toString();
    }
    expect(result.stderr.toString()).toBe('');
    return result.stdout.toString();
  }
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  const commit = (message: string) => {
    git('add', '.');
    git('commit', '-qm', message);
  };
  function json(status: number, ...args: string[]) {
    const report = JSON.parse(run(status, ...args, '--json'));
    for (const groups of [report.added, report.partial, report.loose, report.worst, report.matches]) {
      for (const group of groups ?? []) {
        const places: Span[] = group.places ?? [...group.yours, ...group.has];
        checkRanges(root, places);
        expect(group.lines).toBe(Math.max(...places.map(p => p.endLine - p.startLine + 1)));
      }
    }
    return report;
  }
  return { home, root, git, run, json, write, commit, [Symbol.dispose]: () => rmSync(home, { recursive: true, force: true }) };
}

test('the change check follows renamed copies to their current source lines', () => {
  using repo = fixture();
  const { root, git, json, write, commit } = repo;
  const edited = source.replace('Math.min', 'Math.max');
  const from = 'two\nlines.ts';
  const to = 'moved twin.ts';
  // A copy of whole files. Each place says whether the change added or edited it.
  const group = (kind: string, lines: number, mark: 'new' | 'edited', places: Record<string, boolean>) => ({
    kind, lines, places: Object.entries(places).map(([path, marked]) => ({ path, startLine: 1, endLine: lines, [mark]: marked })),
  });
  function check({ added = [], partial = [] }: { added?: object[]; partial?: object[] } = {}) {
    const report = json(added.length + partial.length ? 1 : 0, '--base', 'HEAD');
    expect(report.added).toEqual(added);
    expect(report.partial).toEqual(partial);
  }
  git('init', '-q');
  git('config', 'diff.autoRefreshIndex', 'false');
  git('config', 'diff.source.binary', 'true');
  git('config', 'diff.source.textconv', 'head -n 1');
  write('.gitattributes', '*.ts diff=source\n');
  write('author.ts', source);
  write(from, source);
  write('00noise.ts', 'export const unchanged = true;\n');
  commit('Two copies');
  utimesSync(join(root, '00noise.ts'), 1000, 1000);
  git('mv', from, to);
  check();
  write('author.ts', source + 'export const note = `section\u2028@@ -2,4 +2,4 @@`;\n');
  check();
  write('author.ts', edited);
  check({ partial: [group('identical', 6, 'edited', { 'author.ts': true, [to]: false })] });
  git('mv', to, 'moved.test.ts');
  check();
  git('mv', 'moved.test.ts', to);
  write(to, edited);
  check();
  // A renamed parameter is still a copy. Other text on screen is not.
  const renamed = section.replaceAll('rows', 'items');
  git('rm', '-qf', 'author.ts', to);
  git('mv', '00noise.ts', 'noise.ts');
  write('a.tsx', section);
  write('b.tsx', renamed);
  write('c.tsx', section.replaceAll('rows', 'lines'));
  write('d.tsx', renamed.replace('Total</', 'Sum</'));
  check({ added: [group('nearly_identical', 8, 'new', { 'a.tsx': true, 'b.tsx': true, 'c.tsx': true })] });
  commit('Four sections');
  write('b.tsx', renamed.replace('* 2', '* 3'));
  check({ partial: [group('nearly_identical', 8, 'edited', { 'b.tsx': true, 'a.tsx': false, 'c.tsx': false })] });
  // Git compares Windows line endings one way for a single file and another for several.
  const windows = (name: string, text: string) => write(name, text.replaceAll('\n', '\r\n'));
  for (const name of ['first.ts', 'second.ts']) windows(name, source);
  commit('Windows line endings');
  write('.gitattributes', '* text=auto\n');
  for (const name of ['first.ts', 'second.ts']) windows(name, edited);
  check({ added: [group('identical', 6, 'new', { 'first.ts': true, 'second.ts': true })] });
}, 30_000);

test('a skipped change, an unreadable file and a clean scan give different answers', () => {
  using repo = fixture();
  const { root, git, write, run } = repo;
  expect(run(2)).toContain('not a git repository');
  git('init', '-q', '-b', 'master');
  write('a.ts', source);
  repo.commit('One function');
  write('task.py', 'print(1)');
  expect(run(0)).toContain('nothing checked');
  write('b.ts', '// @generated\n' + source);
  expect(run(0)).toContain('nothing checked');
  write('b.ts', 'const notice = "do not edit";\n');
  expect(repo.json(0)).toEqual({ base: 'master', files: 2, added: [], partial: [], loose: [] });
  write('b.ts', 'const notice = "do not edit";\n' + source);
  expect(repo.json(1).added[0].places).toEqual([
    { path: 'b.ts', startLine: 2, endLine: 7, new: true },
    { path: 'a.ts', startLine: 1, endLine: 6, new: false },
  ]);
  symlinkSync('loop.ts', join(root, 'loop.ts'));
  expect(run(2, '--json')).toContain('loop.ts');
});

test('only a private cache can hold saved scans; without one the answer is the same', () => {
  using repo = fixture();
  repo.git('init', '-q');
  for (const file of ['a.ts', 'b.ts']) repo.write(file, source);
  const cache = join(repo.home, `nicoslop-${process.geteuid!()}`);
  const other = join(repo.home, 'other');
  mkdirSync(other, { mode: 0o700 });
  symlinkSync(other, cache);
  const expected = repo.json(0, 'repo');
  expect(expected.groups).toBe(1);
  expect(readdirSync(other)).toEqual([]);
  rmSync(cache);
  mkdirSync(cache);
  chmodSync(cache, 0o755);
  expect(repo.json(0, 'repo')).toEqual(expected);
  expect(readdirSync(cache)).toEqual([]);
  rmSync(cache, { recursive: true });
  expect(repo.json(0, 'repo')).toEqual(expected);
  expect(statSync(cache).mode & 0o077).toBe(0);
  expect(readdirSync(cache).length).toBeGreaterThan(0);
  expect(repo.json(0, 'repo')).toEqual(expected);
});

test('partial edits describe only the surviving code, at its current lines', () => {
  using repo = fixture();
  const { git, write, run } = repo;
  git('init', '-q', '-b', 'main');
  write('a.ts', source);
  write('b.ts', source);
  write('long.ts', source.replaceAll('  const', '\n  const'));
  repo.commit('Three copies');
  git('rm', '-q', 'long.ts');
  for (const text of [source.replaceAll('  const', '    const'), source.replace('  return', '  // note\n  return'), 'shared();\n']) {
    write('a.ts', text);
    expect(repo.json(0).partial).toEqual([]);
  }
  for (const text of [
    source.replace(/  return[^]*$/, '  return sum; }\n'),
    'export function total(rows) { return rows.length + 1; }\n',
    'export function total(rows) {\n  if (rows.length) return 0;\n}\n',
    source.replace('return Math', 'return\n  Math'),
  ]) {
    write('a.ts', text);
    const endLine = text.trimEnd().split('\n').length;
    const lines = Math.max(endLine, 6);
    expect(repo.json(1).partial).toEqual([{
      kind: 'identical', lines, places: [
        { path: 'a.ts', startLine: 1, endLine, edited: true },
        { path: 'b.ts', startLine: 1, endLine: 6, edited: false },
      ],
    }]);
    expect(run(1)).toContain(`${lines} lines, 2 places`);
  }
});

test('Git display settings and source lines that resemble headers cannot hide edits', () => {
  using repo = fixture();
  const { git, write, json } = repo;
  git('init', '-q', '-b', 'main');
  git('config', 'diff.noprefix', 'true');
  const text = 'const label = `start\n-- a/twin.ts\n`;\n\n' + source;
  write('one file.ts', text);
  write('twin.ts', source);
  repo.commit('Two copies');
  for (const before of [text, text.replace('-- a/twin.ts', '++ b/twin.ts')]) {
    // On the second pass Git returns both patches together. Only one copy changes.
    const shift = before === text ? 0 : 1;
    if (shift) write('twin.ts', 'export const outside = 1;\n' + source);
    write('one file.ts', before);
    expect(json(0).partial).toEqual([]);
    write('one file.ts', before.replace('Math.min', 'Math.max'));
    expect(json(1).partial[0].places).toEqual([
      { path: 'one file.ts', startLine: 5, endLine: 10, edited: true },
      { path: 'twin.ts', startLine: 1 + shift, endLine: 6 + shift, edited: false },
    ]);
  }
});

test('the base copy comes from Git, even if the bytes on disk look unchanged', () => {
  using repo = fixture();
  const { root, git, write, json } = repo;
  git('init', '-q', '-b', 'main');
  git('config', 'diff.autoRefreshIndex', 'false');
  const view = section.replace('Total</', 'Total\namount</').replaceAll('\n', '\r\n');
  write('.gitattributes', '*.tsx text eol=crlf\n');
  write('a.tsx', view);
  write('b.tsx', view);
  write('a.ts', source.replace('Math.min', 'Math.max'));
  write('b.ts', source);
  repo.commit('Git stores LF; the checkout has CRLF');
  const edited = (status: number) => json(status).partial.map((group: { places: Span[] }) => group.places[0].path);
  expect(edited(0)).toEqual([]);
  write('a.tsx', view.replace('* 2', '* 3'));
  expect(edited(1)).toEqual(['a.tsx']);
  write('a.tsx', view);
  const blob = (file: string) => git('rev-parse', `HEAD:${file}`).toString().trim();
  git('replace', blob('a.ts'), blob('b.ts'));
  utimesSync(join(root, 'a.ts'), 1000, 1000);
  expect(edited(1)).toEqual(['a.ts']);
});

test('each same-named checkout links to its own copies, even after a second collision', () => {
  using repo = fixture(), other = fixture(), third = fixture();
  const checkouts = [repo, other, third];
  for (const [index, checkout] of checkouts.entries()) {
    checkout.git('init', '-q', '-b', 'main');
    checkout.write(`a${index}.ts`, source);
    checkout.write(`b${index}.ts`, source);
    checkout.commit('One group');
  }
  repo.run(0, 'page', ...checkouts.map(c => c.root), '--out', 'report.html');
  const html = readFileSync(join(repo.root, 'report.html'), 'utf8');
  const sections = [...html.matchAll(/<section id="([^"]+)">(.*?)<\/section>/gs)];
  expect(sections).toHaveLength(checkouts.length);
  // With no remote, the only link in each section is its one group tile.
  const groups = sections.map(([, , body]) => {
    const id = body.match(/<details class="grp" id="([^"]+)">/)![1];
    expect(body.match(/<a\b[^>]*>/g)).toEqual([expect.stringContaining(`href="#${id}"`)]);
    return id;
  });
  const targets = [...sections.map(m => m[1]), ...groups].sort();
  expect(new Set(targets).size).toBe(2 * checkouts.length);
  expect(Array.from(html.matchAll(/href="#([^"]+)"/g), m => m[1]).sort()).toEqual(targets);
  expect(Array.from(html.matchAll(/ id="([^"]+)"/g), m => m[1]).sort()).toEqual(targets);
  for (const i of checkouts.keys()) expect(sections.filter(m => m[2].includes(`a${i}.ts`))).toHaveLength(1);
  // Clicking the same link twice doesn't fire a second hashchange.
  const script = html.match(/<script>(.*?)<\/script>/s)![1];
  const group = { tagName: 'DETAILS', open: false, scrollIntoView() {} };
  const location = { hash: '#' + groups[0] };
  const link = new EventTarget();
  const doc = Object.assign(link, {
    getElementById: (id: string) => id === location.hash.slice(1) ? group : null,
    closest: () => location,
  });
  new Function('document', 'window', 'location', script)(doc, new EventTarget(), location);
  expect(group.open).toBe(true);
  group.open = false;
  doc.dispatchEvent(new Event('click'));
  expect(group.open).toBe(true);
});

const steps = (count: number) => Array.from({ length: count }, (_, i) => `step${i}(input.name, input.first, input.last, input.type);\n`).join('');
test('a shorter copy cannot hide the rest of a paste', () => {
  using repo = fixture();
  const { git, write, run } = repo;
  git('init', '-q', '-b', 'main');
  write('a.ts', steps(14));
  write('b.ts', steps(9) + 'finish();\n');
  repo.commit('Shared prefix');
  write('b.ts', steps(9) + 'done();\n');
  expect(repo.json(0).added).toEqual([]);
  for (const end of ['finish', 'done']) {
    write('b.ts', steps(14) + end + '();\n');
    expect(repo.json(1).added[0].lines).toBe(14);
  }
  for (let i = 0; i < 7; i++) write(`short${i}.ts`, steps(9));
  const { worst } = repo.json(0, 'repo');
  expect(worst.map((g: { lines: number }) => g.lines)).toEqual([9, 14]);
  const text = run(0, 'repo');
  for (const p of worst[0].places) expect(text).toContain(`${p.path}:1-9`);
  expect(repo.json(1, 'like', 'a.ts:14').matches[0].has).toEqual([
    { path: 'b.ts', startLine: 1, endLine: 14 },
  ]);
});

test('like counts the requested code once, including two copies in one file', () => {
  using repo = fixture();
  const { git, write, json, home, root } = repo;
  git('init', '-q');
  const text = source.replace('  const positive', '  // note\n  const positive');
  write('both.ts', text + text);
  const like = (target: string, status: number) => json(status, 'like', target);
  symlinkSync(root, join(home, 'alias'));
  mkdirSync(join(root, 'both.ts:4'));
  const first = { path: 'both.ts', startLine: 1, endLine: 7 };
  const second = { path: 'both.ts', startLine: 8, endLine: 14 };
  for (const target of ['both.ts', 'both.ts:4', join(home, 'alias/both.ts')]) {
    expect(like(target, 1).matches).toEqual([{ kind: 'identical', lines: 7, yours: [first], has: [second] }]);
  }
  const draft = '../draft.ts:3';
  write(draft, '\n' + text);
  expect(like(draft, 1).matches).toEqual([{
    kind: 'identical', lines: 7, yours: [{ path: draft, startLine: 2, endLine: 8 }], has: [first, second],
  }]);
  for (const target of ['both.ts:2', draft + ':1', draft + ':3', draft + ':9']) {
    expect(like(target, 0)).toMatchObject({ tooSmall: true, matches: [] });
  }
  write('both.ts', text.replace('100', '`first\nsecond\nlast`').repeat(2));
  expect(like('both.ts:5', 1).matches[0].has).toEqual([{ path: 'both.ts', startLine: 10, endLine: 18 }]);
});

test('an overlap is not proof that the same code was already shown', () => {
  using repo = fixture();
  const { git, write, json } = repo;
  git('init', '-q');
  // The repeated middle appears twice in the draft but only once in the file.
  write('peer.ts', steps(14));
  write('../draft.ts', steps(14) + steps(6).slice(steps(1).length));
  const draft = json(1, 'like', '../draft.ts');
  expect(draft.matches.flatMap((m: { yours: Span[] }) => m.yours)).toContainEqual({
    path: '../draft.ts', startLine: 15, endLine: 19,
  });

  const prepare = 'ops.prepare(input.id, input.name, input.status); ';
  const common = steps(5);
  const finish = common + 'ops.finish();\n';
  write('peer.ts', prepare + finish);
  write('other.ts', finish);
  write('query.ts', prepare + common + finish);
  // All three files share five lines, but only the first stretch includes prepare.
  const { matches } = json(1, 'like', 'query.ts');
  expect(matches).toContainEqual({
    kind: 'identical', lines: 5, yours: [{ path: 'query.ts', startLine: 1, endLine: 5 }],
    has: [{ path: 'peer.ts', startLine: 1, endLine: 5 }],
  });
});

test('select the requested lines before discarding overlapping matches', () => {
  using repo = fixture();
  repo.git('init', '-q');
  const [a, b, c] = steps(3).trimEnd().split('\n');
  repo.write('a.ts', [c, c, a, b, c, a, b, c, c, a, b, c].join('\n'));
  repo.write('b.ts', [a, b, c, c, a, b, c, c, a].join('\n'));
  const { matches } = repo.json(1, 'like', 'b.ts:8-9');
  expect(matches[0].yours).toEqual([{ path: 'b.ts', startLine: 5, endLine: 9 }]);
  expect(matches[0].has).toContainEqual({ path: 'a.ts', startLine: 6, endLine: 10 });
});

test('common boilerplate does not multiply loose suggestions', () => {
  using repo = fixture();
  repo.git('init', '-q');
  // Three similar functions, then 17 copies of each. More than 50 share the same boilerplate.
  for (let i = 0; i < 51; i++) {
    repo.write(`${i}.ts`, source.replace('total(rows', `fn${i}(rows`).replace('  return', '\n\n  return').replace('Math.min', `Math.method${i % 3}`));
    if (i === 2) expect(repo.json(0, 'repo').worst[0].kind).toBe('loosely_similar');
  }
  const result = repo.json(0, 'repo');
  expect(result.groups).toBe(3);
  for (const group of result.worst) {
    expect(group.kind).toBe('identical');
    expect(group.places).toHaveLength(17);
  }
});

test('blank lines, comments and the parser wrapper cannot stretch a short draft', () => {
  using repo = fixture();
  repo.git('init', '-q');
  repo.write('view.tsx', section);
  const draft = section.replace('Total</', 'Sum</');
  const short = draft.slice(0, draft.lastIndexOf('\n'));
  for (const text of [short, '\n' + short, short + '\n// padding', draft]) {
    repo.write('../draft.tsx', text);
    const { matches } = repo.json(0, 'like', '../draft.tsx');
    if (text === draft) {
      expect(matches).toMatchObject([{ kind: 'loosely_similar', lines: 8, yours: [{ startLine: 1, endLine: 8 }] }]);
    } else expect(matches).toEqual([]);
  }
});

test('a fragment can repeat both an imported name and a parameter, but never the wrapper', () => {
  using repo = fixture();
  const { git, json, write } = repo;
  git('init', '-q');
  const draft = '../draft.ts';
  const body = steps(5);
  write('top.ts', 'import { input } from "./lib";\n' + body);
  write('local.ts', `function run(input) {\n${body}}\n`);
  write(draft, body);
  const { matches } = json(1, 'like', draft);
  expect(matches.flatMap((m: { has: object[] }) => m.has)).toEqual([
    { path: 'top.ts', startLine: 2, endLine: 6 }, { path: 'local.ts', startLine: 2, endLine: 6 },
  ]);
  write('wrapped.ts', `function nicoslop$draft() {\n${body.trimEnd()}}`);
  write(draft, '\n' + body.trimEnd());
  for (const range of [':1', ':7']) expect(json(0, 'like', draft + range).matches).toEqual([]);
  for (const match of json(1, 'like', draft).matches) expect(match.lines).toBe(5);
  const short = steps(4).trimEnd();
  write('wrapped.ts', `function nicoslop$draft() {${short}}`);
  write(draft, '\n' + short);
  expect(json(0, 'like', draft)).toMatchObject({ tooSmall: true, matches: [] });
});

const twin = source.replaceAll('rows', 'entries');
type Kind = 'identical' | 'nearly_identical' | 'loosely_similar' | 'none';
const cases: [string, string, string, Kind, number, string][] = [];
function copy(name: string, a: string, b: string, size: number, kind: Kind = 'identical', ext = 'ts') {
  cases.push([name, a, b, kind, size, ext]);
}
function beforeTwin(name: string, prefix: string, ext = 'ts') {
  copy(name, prefix + '\n' + source, twin, 6, 'nearly_identical', ext);
}

beforeTwin('a parameter shadows an import', 'import { rows } from "./data";');
copy('only LF advances a Git line', '/*\u2028\r\u2029*/' + source, source, 6);
for (const args of ['(key: number, rows: number[])', '<key>(rows: number[])']) {
  const method = source.replace(/.*/, `const a = { [key]${args} {`).trimEnd() + ' };';
  copy('computed name outside ' + args, method, method.replace('const a', 'const b').replaceAll('key', 'other'), 0, 'none');
}
// An escaped spelling of a local is still the same name. It cannot map to two different locals.
function alternate(a: string, b: string) {
  const uses = Array.from({ length: 9 }, (_, i) => `out = ${i % 2 ? b : a} + Values.tag${i + 1};`);
  return ['export function run(seed, scale, factor) {', `let ${a} = seed;`, ...(b === 'right' ? ['let right = seed;'] : []),
    'let out = 0;', ...uses, 'return out + scale + factor;', '}'].join('\n');
}
copy('one binding, two spellings', alternate('item', '\\u0069tem'), alternate('left', 'right'), 0, 'none');
const escaped = source.replaceAll('rows', 'ab').replace('(ab:', '(\\u{61}xy\\u{62}: number[], ab:').replace('sum /', 'sum + \\u{61}xy\\u{62}.length /');
copy('text between escapes', escaped, escaped.replaceAll('ab', 'rows').replaceAll('\\u{61}xy\\u{62}', 'entries'), 6, 'nearly_identical');

// The most frequent pairing blocks two others with more support between them.
function conflicting(head: string, args: string[]) {
  const body = args.map((names, i) => `out.push(step${i}(${[...names].join(', ')}));`);
  return [head, 'const out = [];', ...body, 'return out;', '}'].join('\n');
}
const left = conflicting('export function source(x, y) {', ['xx', 'xxxx', 'y', 'yyyy', 'x', 'xxx', 'xxx', 'y', 'xxxx', 'xxx', 'xx', 'xxx', 'yy']);
const right = conflicting('export function target(v, u) {', ['vv', 'vvvv', 'v', 'vvvv', 'v', 'uuu', 'uuu', 'v', 'vvvv', 'uuu', 'vv', 'uuu', 'uu']);
copy('conflicting local names', left, right.replace(/step(0|7|9|10|11)\(/g, 'step$1z('), 17, 'loosely_similar');
for (const row of ['["x", 1]', '{ id: 1, name: "x" }']) {
  const table = `const data = [\n${(row + ',\n').repeat(16)}];`;
  copy('data: ' + row, table, table.replace('data', 'other').replaceAll('"x"', '"y"'), 0, 'none');
}

const signature = '<T>(path: string): Promise<T>';
const callback = source.replace('rows: number[]', 'rows: number[], cb: (<T>(path: string) => Promise<T>)');
copy('parenthesized generic callback', callback, callback.replaceAll('rows', 'entries'), 6, 'nearly_identical', 'tsx');
for (const member of ['ping(): void', 'meta: { id: string }', 'onError: (err: Error) => void']) {
  beforeTwin(member, `interface Client { ${member}; ${signature}; }`, 'tsx');
}
for (const type of [`[{ ${signature} }, number]`, `Readonly<{ ${signature} }>`, `Record<string, { ${signature} }>`,
  `string | { ${signature} }`, `{ ping(): void } & { ${signature} }`]) {
  beforeTwin(type, `type Pair = ${type}`, 'tsx');
}
const jsx = "<Span>(note): don't</Span>";
for (const declaration of [
  `class Client { handler: { ${signature} }; }`,
  `const { client }: { client: { ${signature} } } = getEnv();`,
  `let client!: { ${signature} };`,
  `type Box<T = { ${signature} }> = T;`,
  `interface Box<T = { ${signature} }> { value: T; }`,
  `interface Client { fn(): void\n${signature}; }`,
  `interface Client { config: { name: string }\n${signature} }`,
  `type Client = { ping(): Promise<string>\n${signature} }`,
  'function View() { log(); <Span>(note): a backtick `</Span>; }',
  'const View = () => { function f() {}\n/foo`bar/.test(s); }',
  `type Client = Promise<() => { ${signature} }>`,
  'const views = [{ render: () => { <Span>(note): a backtick `</Span>; } }];',
  'const out = items.map((item): JSX.Element => { <Span>(note): `code</Span>; return <div />; });',
  "const el = <p>Open → the {count} item's `page`</p>;",
  "const el = ready ? <Empty /> : <ns.Box {...rest} a:b='`'>{/* don't */}<>it's</></ns.Box>;",
  'const View = () => { log(); <Span>(note): a backtick `</Span>; }',
  'const view = { render: () => { <Span>(note): a backtick `</Span>; } };',
  `type Fn = (x: string) => { ${signature} };`,
  `let fn: () => { ${signature} };`,
  `export function View(ready: boolean) {
    return <div>{ready ? (<Empty />) : (${jsx})}</div>;
  }`,
]) beforeTwin(declaration, declaration, 'tsx');
const card = source.replace('  const positive', `  const el = <Box footer={${jsx}} />;\n  const positive`);
copy('JSX attribute', card, card.replaceAll('rows', 'entries'), 7, 'nearly_identical', 'tsx');
copy('changed text on screen', section, section.replace('Total</', 'Sum</'), 8, 'loosely_similar', 'tsx');

for (const expr of ['<Box>{function () {} / rates.fuel / 2}</Box>', '`price: ${\nfunction () {} / rates.fuel / 2}`']) {
  const view = source.replace('const positive', `const label = ${expr};\n  const positive`);
  const template = expr.startsWith('`');
  copy('division in ' + expr, view, view.replace('rates.fuel', 'rates.currency'), template ? 8 : 0, template ? 'loosely_similar' : 'none', 'tsx');
}
const grouped = source.replace('const positive', 'const label = <Box>{(flag ?\n value : {} / rates.fuel / 2)}</Box>;\n  const positive');
copy('division in a conditional', grouped, grouped.replace('rates.fuel', 'rates.currency'), 8, 'loosely_similar', 'tsx');
const lines = (make: (i: number) => string) => Array.from({ length: 5 }, (_, i) => make(i)).join('\n');
const call = (i: number) => `process${i}(input.name, input.first, input.last, input.type)`;
const props = lines(i => `item${i}: ${call(i)},`);
const object = `const other = {\n${props}\n};`;
for (const stmt of [`const el = ready ? getA() : { note: ${jsx},\n${props}\n};`,
  `render(ready ? a : { note: ${jsx},\n${props}\n});`]) {
  copy('JSX in conditional object', stmt, object, 5, 'identical', 'tsx');
}
for (const member of [`note: ${jsx}`, 'get\n"mode"() { return 1; }', 'get count(): number\n{ return 1; }',
  'run: function run(x: number): number\n{ return x; }', 'box: class Box\n{ value = 1; }']) {
  copy(member, `const views = { ${member},\n${props}\n};`, object, 5, 'identical', member.includes(jsx) ? 'tsx' : 'ts');
}
copy('object comparisons', `const p = { lo: a < b,\n${props}\nhi: c > (limit + 1) };`, object, 5);
const elements = lines(i => call(i) + ',');
const sums = lines(i => `input.a${i} + input.b${i} + input.c${i} + input.d${i},`);
copy('arithmetic between comparisons', `const p = [a < b,\n${sums}\nc > (limit + 1)];`, `const q = [\n${sums}\n];`, 5);
copy('array comparisons', `const p = [a < b,\n${elements}\nc > (limit + 1)];`, `const q = [\n${elements}\n];`, 5);
for (const op of ['<=', '>=', '^', '+=', '=']) {
  const values = lines(i => `input.a${i}.x.y ${op} input.b${i}.z.w,`);
  copy('array with ' + op, `const p = [a < b,\n${values}\nc > (limit + 1)];`, `const q = [\n${values}\n];`, 5);
}
const fields = lines(i => `input.entries.behavior.number${i}.record.current.value.checked,`);
copy('JS left shift', `const p = [a < b,\n${fields}\nc << d, e > (limit + 1)];`, `const q = [\n${fields}\n];`, 5, 'identical', 'js');
copy('JS shift', `const p = [a < b, c < d,\n${fields}\ne >> (bits + 1)];`, `const q = [\n${fields}\n];`, 5, 'identical', 'js');
for (const bits of ['.5', '1', 'bits']) {
  copy('shift by ' + bits, `const p = [a < b, c < d,\n${fields}\ne >> ${bits}];`, `const q = [\n${fields}\n];`, 5);
}
const bounds = `{\na: input.first < 10,\nb: input.second >= 20,\n${props}\n}`;
for (const [name, holder] of [['array', `const base = [${bounds}];`], ['object', `const base = { nested: ${bounds} };`],
  ['conditional', `const base = ready ? ${bounds} : { a: 1 };`], ['constant', `const base = ${bounds};`]] as const) {
  copy('comparisons in ' + name, holder, `render(${bounds});`, 7);
}
const calls = lines(call);
for (const end of ['`hello`', '0', '"ok"', 'limit()', 'values[0]']) {
  copy(`line ending ${end}`, `const low = x < ${end}\n${calls}\nconst high = z > (limit + tolerance)`, calls, 5);
  beforeTwin(`declaration after ${end}`, 'const x = ' + end + '\nfunction noop() {}\n/foo`bar/.test(s)');
}
const shift = `export function shift(alpha: number, beta: number, gamma: number) {
  const first = alpha < 0
  const second = beta < 10
  const shifted = gamma >> 2
  const r = compute(first, second, shifted, alpha, beta, gamma)
  return format(r, shifted, alpha, beta, gamma)
}`;
for (const expr of ['compute(alpha < 0, beta < 10, gamma >> 2)', '[alpha < 0, beta < 10, gamma >> 2]', 'compute(alpha < 0, beta < 10, gamma >>> beta)', 'compute(alpha < 0, beta < 10, gamma >> -beta)']) {
  const inline = `export function shift(alpha: number, beta: number, gamma: number) {
  const r = ${expr}
  const shifted = gamma * 3
  const amount = compute(r, alpha, beta, gamma, shifted)
  return format(amount, shifted, alpha, beta, gamma)
}`;
  copy(expr, inline, inline.replaceAll('gamma', 'g').replaceAll('beta', 'b').replaceAll('alpha', 'a'), 6, 'nearly_identical');
}
for (const expr of ['gamma >> 2', 'alpha < gamma >> (2)']) {
  const fn = shift.replace('gamma >> 2', expr);
  copy('shift after comparisons: ' + expr, fn, fn.replaceAll('gamma', 'g').replaceAll('beta', 'b').replaceAll('alpha', 'a'), 7, 'nearly_identical');
}
for (const prefix of ['type Item = Base & { id: string }', 'type Item = { x: number } | { y: number }',
  'type Item<T> = T extends string ? { a: T } : { b: number }', 'let item: { id: string }', 'first: second: {}',
  'function f(): api.interface { return val; }', 'class Child extends ns.class {}', 'function f(): { a: string } | null { return null; }', 'function f(): { a: string }[] { return []; }',
  'function f(): -1 | 0 | 1 { return 0; }', 'function f<T>(): T extends string ? 1 : 0 { throw 0; }',
  'module Example {}', 'class Child extends mix(a < b) {}', 'let a = 1, b: { id: string }', 'switch (key) { case 1: {} }',
  'if (a < b) {}', 'class Box { static {} }', 'export default class {}', 'for await (const { a = {} } of rows) {}', 'try {} catch {}',
  'type Box = Array<string>\nfunction noop() {}', 'const items = raw as Array<string>\nfunction noop() {}']) {
  beforeTwin(prefix, prefix + '\n/foo`bar/.test(s)');
}
for (const header of ['class Child implements A, B', 'interface Child extends A, B',
  'function f(): A & B', 'function f(): () => void', 'function f(): "ok"']) {
  beforeTwin(header, header + ' {}\n/foo`bar/.test(s)');
}
const annotated = `class Box {
  data: Array<string>=[];
  read() {
    const out = this.data.map(value => count(value.length, value.trim(), value.toUpperCase()));
    return total(out.length, this.data.length, out.at(0), out.at(-1));
  }
}`;
copy('field assignment', annotated, annotated.replace('>=', '> ='), 7);
const union = annotated.replace('Array<string>', 'undefined | Array<string>');
copy('union field assignment', union, union.replace('>=', '> ='), 7);
for (const type of ['Check <T, number> extends T ? { code: string } : never', 'Check <T, number> & Extra',
  'T extends string ? { a: T } : { b: number }', 'T extends { id: string } ? string : number', 'T extends string ? (x: T) => void : number',
  'T extends string ? -1 : 0', 'T extends string ?\n  string :\n  number', 'Check <T, number> extends T ? string : never', 'Type <abstract\nnew (data: Entry, format: Descriptor) => Result>']) {
  const typed = source.replace('total(rows:', `total<T>(arg: ${type}, rows:`);
  copy(type, typed, typed.replace(' <', '<').replace('\nnew', ' new').replaceAll('rows', 'entries'), typed.split('\n').length - 1, 'nearly_identical');
}
for (const op of ['instanceof', 'in']) {
  const initial = source.replace('const positive', `const check = service.acquire<Record<Key, Task>>\n    ${op} config.Ctor, positive`);
  copy(op, initial, initial.replaceAll('positive', 'valid'), 7, 'nearly_identical');
}
const statement = `process(\n${elements}\n);`;
copy('unbraced else', statement, `function check() { if (flag) for (const row of matrix) while (ok) consume(row); else\n${statement}\n}`, 0, 'none');
for (const loop of ['for (const row of input)', 'while (ok)']) {
  const nested = `function check() {
    if (flag)
      for (const input of matrix)
        ${loop} consume(input);
    else {
      ${lines(i => call(i) + ';')}
    }
  }`;
  copy(loop, nested, nested.replaceAll('input', 'other'), 0, 'none');
}
const members = `interface Child extends ns.Base\n{\n${lines(i => `item${i}: Map<string, Record<string, number>>,`)}
item5: Map<string, Record<string, number>>,
}`;
copy('qualified interface', members, members.replace('ns.Base', 'Base').replace('Child', 'Other'), 6);
const block = `{\n${lines(i => call(i) + ';')}\nfinish(input.name, input.type);\n}`;
const labelled = `function check() {
  for (const input of matrix)
    outer: if (flag) doA(input);
    else {
      ${lines(i => call(i) + ';')}
    }
}`;
for (const loop of [labelled, labelled.replace('outer:', 'do').replace('    }', '    } while (ready);')]) {
  copy('loop local', loop, loop.replaceAll('input', 'other'), 11, 'nearly_identical');
  copy('loop free name', loop, loop.replace('const input', 'const other').replace('doA(input)', 'doA(other)'), 0, 'none');
}
copy('label after else', 'if (flag) noop(); else outer: ' + block, 'function f() ' + block, 6);
copy('label after do', 'do outer: ' + block + ' while (flag);', 'function f() ' + block, 6);

for (const access of ['obj.switch()', 'obj.class', 'obj.interface', 'obj.enum', 'obj?.class', 'obj.const', 'obj.default', 'obj.let', 'obj.extends']) {
  copy(access, access + '\n' + block, 'function f() ' + block, 6);
}
copy('statement after a keyword property', 'obj.switch()\n' + calls, calls, 5);
copy('regex in a case', 'switch (key) { case 1: {}\n/foo`bar/.test(s); }\n' + source, twin, 6, 'nearly_identical');
for (const broken of ['  }\n});', 'const p = {\n  a: [1, (2,\n};', '<<<<<<< HEAD', '@dec\nawait! 1', '/**@a-*/']) {
  beforeTwin('unfinished ' + broken, broken);
}
for (const value of ['3nn', '08n']) {
  const a = source.replace('total(rows:', 'total(n: number, rows:').replace('100', value + ' + n');
  const b = a.replaceAll('rows', 'entries').replace('(n:', '(m:').replace(' + n)', ' + m)');
  if (value === '3nn') copy('unfinished ' + value, a, b, 6, 'nearly_identical');
  else copy('unfinished ' + value, a, b, 0, 'none');
}
for (const name of ['col·leccio', 'リスト・合計', 'row＿list', 'cafe\\u0301']) {
  copy('a local called ' + name, source.replaceAll('rows', name), twin, 6, 'nearly_identical');
}
beforeTwin('escaped type import', 'import \\u0074ype { Foo } from "./x";\nconst x = await /foo`bar/.test(s);');
const script = 'const x = await / rates.a / 2;\n' + calls;
copy('decorator before export', '@dec\nexport {};\n' + script, script, 5);
for (const line of ['export as namespace Lib;', 'const mod = import.source("./m");', 'export @dec;']) {
  copy('not a module: ' + line, line + '\n' + script, script, 6);
}
// A module can still use `await` as the name of a parameter or type.
for (const head of ['export const total = (await: unknown, rows: number[]): await is string => {', 'export const o = { total(await: unknown, rows: number[]): await is string {',
  'export const total = (await: number, rows: number[], first = await) => {', 'export const total = [function (await: number, x = await) { return x; }, (await: number, rows: number[]) => {',
  'export function total<await>(rows: number[]) {', 'import "x";\nfunction total<await>(await: number, rows: number[], first = await) {',
  'export {}; class A { first(x = await) {} total(@dec((await: T) => await) rows: number[]) {']) {
  const named = source.replace(/.*/, head);
  copy(head, named, named.replace(/\bawait\b/g, 'item').replaceAll('rows', 'entries'), 6, 'nearly_identical');
}
const guess = source.replace(/.*/, 'export {}; const r = await / 1; const z = /; 1 ? ({ a }): b\n{ class A { total(@dec(1) rows: number[]) {');
copy('a guess given up at a decorated parameter', guess, guess.replaceAll('rows', 'entries'), 7, 'nearly_identical');
copy('statements read twice', 'import a from "a";\nawait@ a();\n' + source, 'export {};', 0, 'none');
const outer = 'function outer() {\n' + source.replace('export function total', 'function f<T extends await = 1>') + '}';
copy('type default read once', 'async ' + outer, outer, 6);
const decorator = `export {};
(a, 1);
class A {
  m(
    @alpha(beta, gamma, delta, epsilon, dec(await (x)))
    rows: number
  ) {
    ;;;;;
    ;;;;;
    if (rows && x) { ; }
    ;;;;;
  }
}`;
copy('await in a decorator after a comma expression', decorator, decorator.replace('await ', ''), 13, 'loosely_similar');

// Creating a repository takes longer than scanning two files, so the cases share one.
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'nicoslop-parser-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function repo(path: string, ...args: string[]) {
  return execFileSync(cli, ['-C', path, 'repo', '--json', ...args], {
    env: { ...process.env, TMPDIR: join(path, '.git') },
    timeout: 5_000, killSignal: 'SIGKILL',
  });
}

test.each(cases)('parser handles %s', (_, a, b, kind, size, ext) => {
  try {
    writeFileSync(join(root, 'a.' + ext), a);
    writeFileSync(join(root, 'b.' + ext), b);
    const scan = JSON.parse(repo(root).toString());
    expect(scan.files).toBe(2);
    expect(scan.groups).toBe(kind === 'none' ? 0 : 1);
    if (kind !== 'none') {
      const match = scan.worst[0];
      expect(match.kind).toBe(kind);
      expect(match.lines).toBe(size);
      expect(match.places.map((place: { path: string }) => place.path)).toEqual(['a.' + ext, 'b.' + ext]);
      checkRanges(root, match.places);
    }
  } finally {
    for (const file of ['a.', 'b.']) rmSync(join(root, file + ext), { force: true });
  }
});

test('matching preserves loose groups, ranges and order across conflicting renames and edits', () => {
  const path = mkdtempSync(join(tmpdir(), 'nicoslop-match-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: path });
    // Keep the same edits across runs. The 54 and 18 copies straddle the 50-copy cutoff.
    let seed = 7;
    const pick = (n: number) => (seed = seed * 16807 % 2147483647) % n;
    for (let i = 0; i < 54; i++) writeFileSync(join(path, 'common' + i + '.ts'), source);
    for (let i = 0; i < 18; i++) {
      const x = 'x' + i, y = 'y' + i;
      const body: string[] = [];
      for (let j = 0; j < 24; j++) {
        const k = pick(4) ? j : pick(24);
        const a = pick(3) ? x : y;
        const line = `step${k}(${a}.field${k}, ${y}, ${x}.data${k}, ${a}, ${y});`;
        switch (pick(9)) {
          case 0: continue;
          case 1: body.push(line); break;
          case 2: body.splice(-1, 0, line); continue;
        }
        body.push(line);
      }
      const edited = `export function f${i}(${x}, ${y}) {\n${body.join('\n')}\n}\n`;
      writeFileSync(join(path, i + '.ts'), edited + source.replace('Math.min', 'Math.max'));
    }
    const report = repo(path, '--limit', '100000');
    // Pin all 26 groups from 1ee7b9b (24 loose, up to eight places each), including ranges and order.
    expect(Bun.CryptoHasher.hash('sha256', report, 'hex')).toBe('ab9d3c43556503c1f007bd8bf295e728eee0110ca00ca901cef602ede1d20044');
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
