import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspect, committed, scanner } from './scan'
import { focusLines, guidance, locationOf, outcome, scope, titleOf } from './evidence'

const usage = `bun review/run.ts [-C dir] [--base ref | like file[:from-to] | repo [--limit n] | page [dirs...]] [--out new.html]
Without --out, print the evidence here. Use --out for a local comparison including source. Page requires --out.`

const controls = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g
const escapeControls = (s: string) => s.replace(controls,
  c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

// Printable paths can be fed back to like. Quote unsafe labels to distinguish
// them from actual filenames containing a literal escape sequence.
const safe = (s: string) => s.search(controls) < 0 ? s : escapeControls(JSON.stringify(s))
const excerpt = (s: string) => escapeControls(s.replaceAll('\\', '\\\\'))

export function brief(scan: ReturnType<typeof inspect>) {
  const lines = [safe(scope(scan))]
  if (!scan.groups.length) lines.push(outcome(scan))
  for (const group of scan.groups) {
    const focus = focusLines(group)
    lines.push('', titleOf(group), guidance(group))
    if (focus?.length) lines.push(`  Current differences · ${Math.min(6, focus.length)} of ${focus.length} lines`)
    for (const p of group.places) {
      lines.push(`  ${p.role.padEnd(9)}  ${safe(locationOf(p))}`)
      for (const i of focus?.slice(0, 6) ?? []) lines.push(`             ${p.startLine + i}  ${excerpt(p.code[i])}`)
    }
    if (!focus) lines.push('  Compare full ranges. No line alignment assumed.')
    else if (!focus.length) lines.push('  Same text across the reported lines.')
  }
  return lines.join('\n')
}

export async function writeReview(path: string, scans: unknown[], sample?: unknown) {
  const { outputs, success, logs } = await Bun.build({
    entrypoints: [join(import.meta.dir, 'view.js')], target: 'browser', minify: true
  })
  if (!success) throw new AggregateError(logs, 'Could not build the reader')
  const asset = (name: string) => readFileSync(join(import.meta.dir, name), 'utf8')
  const icon = Buffer.from(asset('../assets/nicoslop-icon.svg')).toString('base64')
  const data = JSON.stringify({ scans, sample }).replaceAll('<', '\\u003c')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>nicoslop · Review</title>
<link rel="icon" href="data:image/svg+xml;base64,${icon}">
<style>${asset('style.css')}</style></head>
<body><header><div class="brand"><img width="30" height="30" alt="" src="data:image/svg+xml;base64,${icon}">nicoslop</div>
<div id="versions" role="group" aria-label="Version"></div></header>
<div id="tools"></div><main id="work"></main><dialog aria-labelledby="sheetTitle"></dialog>
<div id="announce" role="status" class="sr"></div>
<noscript>This comparison needs JavaScript. The native command still works offline.</noscript>
<script id="data" type="application/json">${data}</script><script>${await outputs[0].text()}</script></body></html>`
  writeFileSync(path, html, { mode: 0o600, flag: 'wx' })
  console.error(sample ? `Synthetic sample written to ${path}` : `${path} includes source excerpts. Keep it local.`)
}

async function main(args: string[]) {
  if (args.includes('--help') || args.includes('-h')) return console.log(usage)
  if (args.includes('--json') && !args.includes('--out')) {
    const native = Bun.spawnSync([scanner, ...args], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' })
    process.exitCode = native.exitCode ?? 2
    return
  }
  const dir = args[0] === '-C' ? args.splice(0, 2)[1] : '.'
  const i = args.indexOf('--out')
  const path = i < 0 ? null : args.splice(i, 2)[1]
  if (!dir || (i >= 0 && !path) || args.includes('--out') || args.includes('--json') || args.includes('-C'))
    throw Error(usage)
  if (args[0] === 'page') {
    if (!path) throw Error(usage)
    return writeReview(path, [committed(args.slice(1), dir)])
  }
  const input = args[0] === 'like' && args[1] === '-' ? await Bun.stdin.bytes() : undefined
  const scan = inspect(dir, args, !!path, input)
  if (path) await writeReview(path, [scan])
  console.log(brief(scan))
  process.exitCode = scan.status
}

if (import.meta.main) main(process.argv.slice(2)).catch(e => {
  console.error(`Review unavailable. ${safe(e.message)}`)
  process.exitCode = 2
})
