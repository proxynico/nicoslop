import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

test('the change check follows renamed copies to their current source lines', () => {
  const root = mkdtempSync(join(tmpdir(), 'nicoslop-change-'));
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: join(root, '.git') };
  const edited = source.replace('Math.min', 'Math.max');
  const from = 'two\nlines.ts';
  const to = 'moved twin.ts';
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: root, env, stdio: 'pipe' });
  // A copy of whole files. Each place says whether the change added or edited it.
  const group = (kind: string, lines: number, mark: 'new' | 'edited', places: Record<string, boolean>) => ({
    kind, lines, places: Object.entries(places).map(([path, marked]) => ({ path, startLine: 1, endLine: lines, [mark]: marked })),
  });
  function check({ added = [], partial = [] }: { added?: object[]; partial?: object[] } = {}) {
    // A stuck scanner can take 8 GB in five seconds, so don't let it run for the whole test's thirty.
    const result = Bun.spawnSync([cli, '-C', root, '--base', 'HEAD', '--json'], { env, timeout: 5_000, killSignal: 'SIGKILL' });
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(added.length + partial.length ? 1 : 0);
    const report = JSON.parse(result.stdout.toString());
    expect(report.added).toEqual(added);
    expect(report.partial).toEqual(partial);
  }
  try {
    git('init', '-q');
    git('config', 'diff.autoRefreshIndex', 'false');
    git('config', 'diff.source.binary', 'true');
    git('config', 'diff.source.textconv', 'head -n 1');
    writeFileSync(join(root, '.gitattributes'), '*.ts diff=source\n');
    writeFileSync(join(root, 'author.ts'), source);
    writeFileSync(join(root, from), source);
    writeFileSync(join(root, '00noise.ts'), 'export const unchanged = true;\n');
    git('add', '.');
    git('commit', '-qm', 'Two copies');
    utimesSync(join(root, '00noise.ts'), 1000, 1000);
    git('mv', from, to);
    check();
    writeFileSync(join(root, 'author.ts'), source + 'export const note = `section\u2028@@ -2,4 +2,4 @@`;\n');
    check();
    writeFileSync(join(root, 'author.ts'), edited);
    check({ partial: [group('identical', 6, 'edited', { 'author.ts': true, [to]: false })] });
    git('mv', to, 'moved.test.ts');
    check();
    git('mv', 'moved.test.ts', to);
    writeFileSync(join(root, to), edited);
    check();
    // A renamed parameter is still a copy. Other text on screen is not.
    const renamed = section.replaceAll('rows', 'items');
    git('rm', '-qf', 'author.ts', to);
    git('mv', '00noise.ts', 'noise.ts');
    writeFileSync(join(root, 'a.tsx'), section);
    writeFileSync(join(root, 'b.tsx'), renamed);
    writeFileSync(join(root, 'c.tsx'), section.replaceAll('rows', 'lines'));
    writeFileSync(join(root, 'd.tsx'), renamed.replace('Total</', 'Sum</'));
    check({ added: [group('nearly_identical', 8, 'new', { 'a.tsx': true, 'b.tsx': true, 'c.tsx': true })] });
    git('add', '.');
    git('commit', '-qm', 'Four sections');
    writeFileSync(join(root, 'b.tsx'), renamed.replace('* 2', '* 3'));
    check({ partial: [group('nearly_identical', 8, 'edited', { 'b.tsx': true, 'a.tsx': false, 'c.tsx': false })] });
    // Git compares Windows line endings one way for a single file and another for several.
    const windows = (name: string, text: string) => writeFileSync(join(root, name), text.replaceAll('\n', '\r\n'));
    for (const name of ['first.ts', 'second.ts']) windows(name, source);
    git('add', '.');
    git('commit', '-qm', 'Windows line endings');
    writeFileSync(join(root, '.gitattributes'), '* text=auto\n');
    for (const name of ['first.ts', 'second.ts']) windows(name, edited);
    check({ added: [group('identical', 6, 'new', { 'first.ts': true, 'second.ts': true })] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

const twin = source.replaceAll('rows', 'entries');
type Kind = 'identical' | 'nearly_identical' | 'loosely_similar' | 'none';
const cases: [string, string, string, Kind, number, string][] = [];
function copy(name: string, a: string, b: string, size: number, kind: Kind = 'identical', ext = 'ts') {
  cases.push([name, a, b, kind, size, ext]);
}
function beforeTwin(name: string, prefix: string, ext = 'ts') {
  copy(name, prefix + '\n' + source, twin, 6, 'nearly_identical', ext);
}

const signature = '<T>(path: string): Promise<T>';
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
copy('shift after comparisons', shift, shift.replaceAll('gamma', 'g').replaceAll('beta', 'b').replaceAll('alpha', 'a'), 7, 'nearly_identical');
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
for (const broken of ['  }\n});', 'const p = {\n  a: [1, (2,\n};', '<<<<<<< HEAD', '@dec\nawait! 1']) {
  beforeTwin('unfinished ' + broken, broken);
}
for (const name of ['col·leccio', 'リスト・合計', 'row＿list', 'cafe\\u0301']) {
  copy('a local called ' + name, source.replaceAll('rows', name), twin, 6, 'nearly_identical');
}
beforeTwin('escaped type import', 'import \\u0074ype { Foo } from "./x";\nconst x = await /foo`bar/.test(s);');
const script = 'const x = await / rates.a / 2;\n' + calls;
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
