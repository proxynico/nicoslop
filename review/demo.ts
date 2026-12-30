// All executable examples are authored here. Never import or run scanned files.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { committed, inspect } from './scan'
import { writeReview } from './run'

const before = `export function storage(days) {
  const freeDays = 5
  const dailyRate = 80
  const stay = Math.max(0, Math.ceil(days))
  const billed = Math.max(0, stay - freeDays)
  const subtotal = billed * dailyRate
  return Math.round(subtotal * 100) / 100
}
`

const reference = `export function reference(raw: string) {
  const clean = raw.trim().toUpperCase()
  const id = clean.replace(/[^A-Z0-9]/g, '')
  if (!id.startsWith('HK')) return null
  const serial = id.slice(2).padStart(7, '0')
  if (serial.length !== 7) return null
  return ['HK', serial].join('-')
}
`

const draft = `export function display(raw: string) {
  const clean = raw.trim().toUpperCase()
  const id = clean.replace(/[^A-Z0-9]/g, '')
  if (!id.startsWith('HK')) return null
  const serial = id.slice(2).padStart(7, '0')
  if (serial.length !== 7) return null
  return ['HK', serial].join(' ')
}
`

export function sampleData() {
  const temp = mkdtempSync(join(tmpdir(), 'nicoslop-example-'))
  const root = join(temp, 'harbor')
  try {
    for (const dir of ['air', 'sea']) mkdirSync(join(root, dir), { recursive: true })
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Example',
      '-c', 'user.email=trial@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', HOME: temp, GIT_CEILING_DIRECTORIES: temp }
    })
    git('init', '-q', '-b', 'main')
    const write = (path: string, text: string) => writeFileSync(join(root, path), text)
    const after = before.replace('freeDays = 5', 'freeDays = 7')
    if (before === after) throw Error('The storage example changed')
    const paths = ['sea/quote.ts', 'air/invoice.ts', 'sea/invoice.ts']
    for (const path of paths) write(path, before)
    write('reference.ts', reference)
    git('add', '.')
    git('commit', '-qm', 'Original rates')
    write(paths[0], after)
    write('sea/manifest.ts', reference)
    const change = inspect(root, [], true)
    const scans = [change, inspect(root, ['like', '-'], true, Buffer.from(draft)),
      inspect(root, ['repo'], true), committed([root])]
    // Only these two fixed functions in this script produce the example outputs.
    const fees = [before, after].map(source => {
      const calculate = Function('return ' + source.slice('export '.length))()
      return Array.from({ length: 11 }, (_, day) => calculate(day))
    })
    return { scans, sample: { fees, paths } }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { scans, sample } = sampleData()
  await writeReview(process.argv[2] ?? 'harbor.html', scans, sample)
}
