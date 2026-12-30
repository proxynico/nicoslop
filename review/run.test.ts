import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sampleData } from './demo'
import { focusLines } from './evidence'
import { brief, writeReview } from './run'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'review-'))
  const root = join(dir, 'trial')
  const env = { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: dir }
  mkdirSync(root)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, env })
  git('init', '-q', '-b', 'main')
  const run = (status: number, ...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'run.ts'), '-C', root, ...args], { env })
    expect(result.exitCode, result.stderr.toString()).toBe(status)
    if (status === 2) expect(result.stdout.toString()).toBe('')
    return (status === 2 ? result.stderr : result.stdout).toString()
  }
  return { dir, root, git, run, [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }) }
}

test('real snapshots distinguish historical identity, current values and a separate new copy', async () => {
  using f = fixture()
  const { scans, sample } = sampleData()
  const [change, draft, tree, page] = scans
  if (!('groups' in change) || !('groups' in draft) || !('groups' in tree) || !('html' in page)) throw Error('Missing sample')
  expect(change.status).toBe(1)
  expect(change.groups.map(g => g.type)).toEqual(['partial', 'added'])
  const partial = change.groups[0]
  expect(partial.kind).toBe('identical')
  expect(focusLines(partial)).toEqual([1])
  expect(partial.places.map(p => [p.role, p.path, p.code[1].trim()])).toEqual([
    ['Edited', 'sea/quote.ts', 'const freeDays = 7'],
    ['Unchanged', 'air/invoice.ts', 'const freeDays = 5'],
    ['Unchanged', 'sea/invoice.ts', 'const freeDays = 5']
  ])
  expect(brief(change)).toContain('identical at base')
  expect(sample.fees.map(days => days.slice(5, 9))).toEqual([[0, 80, 160, 240], [0, 0, 0, 80]])
  expect(draft.query.path).toBe('(stdin)')
  expect(tree.groups[0].kind).toBe('nearly_identical')
  expect(page.html).toContain('const freeDays = 5')
  expect(page.html).not.toContain('const freeDays = 7')
  expect(page.html).not.toContain('sea/manifest.ts')
  const target = join(f.dir, 'test.html')
  await writeReview(target, scans, sample)
  const data = readFileSync(target, 'utf8').match(/type="application\/json">(.+?)<\/script>/s)
  expect(JSON.parse(data![1])).toEqual(JSON.parse(JSON.stringify({ scans, sample })))
}, 20000)

test('a failing command, no coverage, short draft and a checked change stay distinct', () => {
  using f = fixture()
  const { root, git, run } = f
  writeFileSync(join(root, 'readme.md'), 'Test')
  git('add', '.')
  git('commit', '-qm', 'Documentation only')
  expect(run(0)).toContain('Nothing checked')
  writeFileSync(join(root, 'new.js'), 'const x = 1')
  expect(run(0, 'like', 'new.js')).toContain('Too small')
  expect(JSON.parse(run(0, 'like', 'new.js', '--json')).tooSmall).toBe(true)
  expect(run(0)).toContain('No copies flagged')
  const path = join(f.dir, 'record.html')
  expect(run(2, '--base', 'missing', '--out', path)).toContain('Review unavailable')
  expect(Bun.file(path).size).toBe(0)
  writeFileSync(path, 'Original')
  expect(run(2, '--out', path)).toContain('EEXIST')
  expect(readFileSync(path, 'utf8')).toBe('Original')
  symlinkSync(path, join(root, 'link.js'))
  expect(run(2)).toContain('outside the checkout')
}, 15000)

test('current files, escaped text, external drafts and advisory-only matches', () => {
  using f = fixture()
  const { root, run, git } = f
  const block = `export function total(rows) {
  const ids = rows.map(r => r.id.toUpperCase())
  const valid = ids.filter(id => id.startsWith('AB'))
  const parts = valid.map(id => id.slice(2))
  const active = parts.filter(id => id.length > 3)
  const numbers = active.map(Number)
  return Math.min(...numbers) + 1
}
`
  writeFileSync(join(root, 'a.js'), block)
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(root, 'b.js'), block.replace('Math.min', 'Math.max'))
  expect(run(0)).toContain('Advisory only')
  writeFileSync(join(f.dir, 'external.js'), block)
  expect(run(1, 'like', '../external.js:1-8')).toContain('a.js:1-8')
  // Entering a directory link and then its parent must reach the same
  // project and draft as the scanner, even with a namesake in this root.
  const other = join(f.dir, 'neighbor')
  mkdirSync(join(other, 'inner'), { recursive: true })
  git('-C', other, 'init', '-q', '-b', 'main')
  git('-C', other, 'commit', '--allow-empty', '-qm', 'Neighbor')
  symlinkSync(join(other, 'inner'), join(root, 'alias'))
  writeFileSync(join(other, 'a.js'), block.replace(' + 1', ' + 13'))
  expect(run(1, 'like', 'alias/../a.js:1-8')).toContain('Math.min(...numbers) + 13')
  const page = join(f.dir, 'neighbor.html')
  run(0, 'page', 'alias/..', '--out', page)
  expect(readFileSync(page, 'utf8')).toContain('Copied code in neighbor')
  symlinkSync(other, join(root, '-archive'))
  const linked = join(f.dir, 'linked.html')
  run(0, 'page', '-archive', '--out', linked)
  expect(readFileSync(linked, 'utf8')).toContain('Copied code in neighbor')
  const nested = join(root, 'nested')
  mkdirSync(nested)
  const source = block.replace(' + 1', ' + 1 /* </script> */')
  writeFileSync(join(nested, 'copy.js'), source)
  const file = join(f.dir, 'review.html')
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'run.ts'), '-C', nested,
    'like', 'copy.js:1-8', '--out', file])
  expect(result.exitCode, result.stderr.toString()).toBe(1)
  expect(result.stdout.toString()).toContain('nested/copy.js')
  expect(readFileSync(file, 'utf8')).not.toContain('/* </script> */')
  expect(JSON.parse(run(1, '--json')).added[0].places.map(p => p.path)).toContain('nested/copy.js')
  expect(run(0, 'repo', '--limit', '1')).toMatch(/1 of \d+ groups/)
}, 15000)

test('never align shifted, truncated or advisory ranges', () => {
  const a = { code: ['a', 'b'] }
  const b = { code: ['a', 'c'] }
  expect(focusLines({ places: [a, b] })).toEqual([1])
  expect(focusLines({ places: [a, { code: ['b'] }] })).toBeNull()
  expect(focusLines({ places: [a, { ...b, truncated: true }] })).toBeNull()
  expect(focusLines({ places: [a, b], kind: 'loosely_similar' })).toBeNull()
})

test('line endings do not crowd the actual change out of the terminal', () => {
  using f = fixture()
  const text = `export function price(days) {
  const daily = 40
  const period = Math.max(0, days)
  const nights = Math.ceil(period)
  const net = Math.round(nights * daily)
  const cents = net * 100
  const currency = "EUR"
  return currency + Math.max(0, Math.floor(cents)).toString()
}
`
  const windows = text.replaceAll('\n', '\r\n')
  writeFileSync(join(f.root, 'a.js'), windows)
  writeFileSync(join(f.root, 'b.js'), windows)
  f.git('add', '.')
  f.git('commit', '-qm', 'Two prices')
  writeFileSync(join(f.root, 'a.js'), text.replace('EUR', 'HKD'))
  const report = f.run(1)
  expect(report).toContain('1 of 1 lines')
  expect(report).toContain('7    const currency = "HKD"')
  expect(report).toContain('7    const currency = "EUR"')
  expect(report).not.toContain('\\r')
  const raw = (tag: string) => text.replace('"EUR"', 'String.raw`' + tag + '`')
  writeFileSync(join(f.root, 'a.js'), raw('EUR\t'))
  writeFileSync(join(f.root, 'b.js'), raw('EUR\\u0009'))
  const both = f.run(0, 'repo')
  expect(both).toContain('EUR\\u0009')
  expect(both).toContain('EUR\\\\u0009')
  writeFileSync(join(f.root, 'one\\copy.js'), raw('EUR\t'))
  const address = f.run(0, 'repo').match(/one\S+\.js:\d+-\d+/)![0]
  expect(address).toBe('one\\copy.js:1-9')
  expect(f.run(1, 'like', address)).toContain('one\\copy.js:1-9')
  for (const name of ['two\tcopy.js', 'two\\tcopy.js']) writeFileSync(join(f.root, name), text)
  const labels = f.run(0, 'repo')
  expect(labels).toContain('"two\\tcopy.js:1-9"')
  expect(labels).toContain('  two\\tcopy.js:1-9')
  expect(labels).not.toContain('\t')
})
