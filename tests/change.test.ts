import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the change check follows renamed copies to their current source lines', () => {
  const root = mkdtempSync(join(tmpdir(), 'nicoslop-change-'));
  const cli = join(import.meta.dir, '../src/cli.ts');
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: join(root, '.git') };
  const source = [
    'export function total(rows: number[]) {',
    '  const positive = rows.filter(value => value > 0);',
    '  const capped = positive.map(value => Math.min(value, 100));',
    '  const sum = capped.reduce((total, value) => total + value, 0);',
    '  return Math.round(sum / Math.max(capped.length, 1));',
    '}',
  ].join('\n') + '\n';
  const edited = source.replace('Math.min', 'Math.max');
  const from = 'two\nlines.ts';
  const to = 'moved twin.ts';
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: root, env, stdio: 'pipe' });
  function check(untouched?: string) {
    const result = Bun.spawnSync([process.execPath, cli, '-C', root, '--base', 'HEAD', '--json'], { env });
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(untouched ? 1 : 0);
    const report = JSON.parse(result.stdout.toString());
    expect(report.added).toEqual([]);
    expect(report.partial).toEqual(untouched ? [{
      kind: 'identical', lines: 6, places: [
        { path: 'author.ts', startLine: 1, endLine: 6, edited: true },
        { path: untouched, startLine: 1, endLine: 6, edited: false },
      ],
    }] : []);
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
    check(to);
    git('mv', to, 'moved.test.ts');
    check();
    git('mv', 'moved.test.ts', to);
    writeFileSync(join(root, to), edited);
    check();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
