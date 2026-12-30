import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

export const scanner = join(import.meta.dir, '../dist/nicoslop')
type Span = { path: string, startLine: number, endLine: number, edited?: boolean, new?: boolean }
type Match = { kind: string, lines: number, places: Span[] }
type Like = Omit<Match, 'places'> & { yours: Span[], has: Span[] }
type Report = {
  files: number, base: string, partial: Match[], added: Match[], loose: Match[],
  worst: Match[], groups: number, query: Span, matches: Like[], tooSmall: boolean
}

function run(dir: string, args: string[], stdin?: Uint8Array) {
  const result = Bun.spawnSync([scanner, '-C', dir, ...args], { stdin: stdin ?? 'ignore' })
  if (result.exitCode !== 0 && result.exitCode !== 1)
    throw Error(result.stderr.toString().trim() || 'Scanner stopped without a result')
  return { status: result.exitCode, text: result.stdout.toString() }
}

export function committed(dirs: string[], dir = '.') {
  const temp = mkdtempSync(join(tmpdir(), 'nicoslop-page-'))
  try {
    const path = join(temp, 'original.html')
    const paths = dirs.map(d => d.startsWith('-') ? './' + d : d)
    run(dir, ['page', ...paths, '--out', path])
    // The embedded, offline copy needs neither of the hosted icons.
    const html = readFileSync(path, 'utf8').replace(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g, '')
    return { mode: 'page', title: 'Default branch', html }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function sources(root: string, draftPath?: string, stdin?: Uint8Array) {
  const files = new Map<string, string[]>()
  return (p: Span, role: string) => {
    const draft = role === 'Yours'
    const piped = draft && p.path === '(stdin)' && stdin != null
    const path = piped ? '' : realpathSync.native(draft && draftPath ? draftPath : resolve(root, p.path))
    if (!draft && root !== '/' && !path.startsWith(root + '/'))
      throw Error(`Outside checkout: ${p.path}`)
    let lines = files.get(path)
    if (!lines) {
      const source = piped ? Buffer.from(stdin).toString() : readFileSync(path, 'utf8')
      lines = source.split(/\r?\n/)
      files.set(path, lines)
    }
    if (p.startLine < 1 || p.endLine > lines.length || p.startLine > p.endLine)
      throw Error(`Cannot read the reported lines of ${p.path}. Run again.`)
    return { ...p, role, code: lines.slice(p.startLine - 1, p.endLine) }
  }
}

function collect(r: Report, read: ReturnType<typeof sources>) {
  const group = (g: Match, type: string) => ({
    type, kind: g.kind, lines: g.lines, places: g.places.map(p =>
      read(p, p.edited != null ? (p.edited ? 'Edited' : 'Unchanged')
        : p.new != null ? (p.new ? 'New' : 'Existing') : 'Source'))
  })
  if (r.matches) return r.matches.map(g => ({
    type: 'like', kind: g.kind, lines: g.lines,
    places: [...g.yours.map(p => read(p, 'Yours')), ...g.has.map(p => read(p, 'Existing'))]
  }))
  if (r.worst) return r.worst.map(g => group(g, 'repo'))
  return [
    ...r.partial.map(g => group(g, 'partial')),
    ...r.added.map(g => group(g, 'added')),
    ...r.loose.map(g => group(g, 'loose'))
  ]
}

export function inspect(dir: string, args: string[], withOriginal: boolean, stdin?: Uint8Array) {
  const root = realpathSync(execFileSync('git', ['-C', dir, '-c', 'core.fsmonitor=false',
    'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: 'pipe' }).replace(/\n$/, ''))
  const scan = () => run(dir, [...args, '--json'], stdin)
  const { status, text } = scan()
  const r: Report = JSON.parse(text)
  // Native 'like' normalizes tracked files to the root but leaves external
  // drafts as typed. Reopen only the explicit input, relative to its caller.
  const target = r.query?.startLine ? args[1].replace(/:\d+(?:-\d+)?$/, '') : args[1]
  // Let the filesystem follow directory links before interpreting a subsequent "..".
  const draft = r.query && target !== '-' ? (isAbsolute(target) ? target : `${dir}/${target}`) : undefined
  const load = () => collect(r, sources(root, draft, stdin))
  const groups = load()
  let original = ''
  if (withOriginal) {
    const plain = run(dir, args, stdin)
    // A comparison must not mix a stale location list with a different scan.
    if (plain.status !== status || text !== scan().text || JSON.stringify(groups) !== JSON.stringify(load()))
      throw Error('Source or scan changed during capture. Run again.')
    original = plain.text
  }
  const title = r.query ? 'Code draft' : r.worst ? 'Working tree' : 'Change'
  return { mode: 'scan', title, name: basename(root), status, original, groups, files: r.files,
    total: r.groups ?? groups.length, base: r.base, query: r.query, tooSmall: r.tooSmall }
}
