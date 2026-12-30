import { classify, focusLines, guidance, locationOf, outcome, scope, titleOf } from './evidence'
import { fromPage } from './page'

const { scans, sample } = JSON.parse(document.getElementById('data').textContent)
const work = document.getElementById('work')
const dialog = document.querySelector('dialog')
const tools = document.getElementById('tools')
const versions = document.getElementById('versions')
const say = text => { document.getElementById('announce').textContent = text }

function el(tag, cls, ...children) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  node.append(...children)
  return node
}

function button(text, action, cls = '', pressed) {
  const b = el('button', cls, text)
  b.onclick = action
  if (pressed !== undefined) b.setAttribute('aria-pressed', pressed)
  return b
}

function sheet(title, ...items) {
  const heading = el('h2', '', title)
  heading.id = 'sheetTitle'
  dialog.replaceChildren(el('div', 'between', heading, button('Close', () => dialog.close(), 'quiet')), ...items)
  dialog.showModal()
}

const drafts = new Map()
let scan, group, original, days = 6
const session = scans.map(() => ({ selected: 0, undo: [] }))
const state = () => session[scans.indexOf(scan)]
const kind = g => g.kind.replaceAll('_', ' ')
const current = g => g.places[0]
const trialGroup = () => sample && scan.groups?.find(g => g.places.length === sample.paths.length &&
  g.places.every(p => sample.paths.includes(p.path)))
const trial = () => group && group === trialGroup()
const noteFor = g => drafts.get(g) ?? { choices: new Map() }

function route(target, index, old = original) {
  const fragment = [old ? 'original' : 'review', scans.indexOf(target), index].join('/')
  if (location.hash !== '#' + fragment) location.hash = fragment
}

function visit() {
  const active = document.activeElement
  const focus = versions.contains(active) ? '#versions [aria-pressed=true]' :
    tools.contains(active) ? '.modes [aria-pressed=true]' : null
  if (dialog.open) dialog.close()
  const [version, n, i] = location.hash.slice(1).split('/')
  original = version === 'original'
  scan = scans[Number(n)] ?? scans[0]
  const defaultPage = scan.mode === 'page'
  if (defaultPage && !scan.groups) {
    try { Object.assign(scan, fromPage(scan.html)) }
    catch { scan.error = true }
  }
  state().selected = scan.groups?.[Number(i)] ? Number(i) : 0
  group = scan.groups?.[state().selected]
  versions.replaceChildren(...['Original', 'Review'].map((v, j) =>
    button(v, () => route(scan, state().selected, j === 0), '', original === (j === 0))))
  const modes = el('nav', 'modes')
  for (const [index, s] of scans.entries())
    modes.append(button(s.title, () => route(s, session[index].selected), '', s === scan))
  const label = defaultPage ? 'Committed default branch' : `${scan.name} / ${scope(scan)}`
  tools.replaceChildren(el('div', 'scope', sample ? 'Sample · ' : '', label))
  if (scans.length > 1) tools.append(modes)
  work.replaceChildren()
  if (original) showOriginal()
  else if (scan.error) work.append(el('h1', '', 'Couldn’t read this report. Open Original.'))
  else if (!group) work.append(el('h1', 'empty', defaultPage ? 'No groups reported.' : outcome(scan)))
  else showReview()
  if (defaultPage && scan.repos && !original) {
    const summary = el('details', 'repos', el('summary', '', 'Projects and revisions'))
    for (const r of scan.repos)
      summary.append(el('p', '', `${r.name} · ${r.count} ${r.count === 1 ? 'group' : 'groups'} · ${r.revision}`))
    work.append(summary)
  }
  if (focus) document.querySelector(focus)?.focus({ preventScroll: true })
  else if (work.querySelector('h1')) {
    const h = work.querySelector('h1')
    h.tabIndex = -1
    if (active !== document.body) h.focus({ preventScroll: true })
  }
  window.scrollTo(0, 0)
  say(`${original ? 'Original' : 'Review'}, ${scan.title}, ${group ? titleOf(group) : label}`)
}

function showOriginal() {
  if (scan.html) {
    if (trialGroup()) work.append(button('Try storage fees', showTrial, 'outline'))
    const frame = el('iframe')
    frame.title = 'Original nicoslop page'
    frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox')
    frame.srcdoc = scan.html.replace('<head>', '<head><base href="about:srcdoc">')
    work.append(frame)
    return
  }
  const source = el('div', 'raw')
  source.append(el('pre', 'terminal', scan.original))
  const refs = new Map()
  for (const g of scan.groups) for (const p of g.places) {
    const prefix = g.type === 'like' ? p.role + ' · ' : ''
    refs.set(prefix + locationOf(p), p)
  }
  if (refs.size) source.append(el('h2', '', 'Source excerpts'))
  for (const [label, p] of refs)
    source.append(el('details', '', el('summary', '', label), sourceCode(p)))
  if (trialGroup()) source.insertBefore(button('Try storage fees', showTrial, 'outline'), source.children[1])
  work.append(source)
}

function sourceCode(p) {
  const block = el('div', 'source')
  for (const [i, line] of p.code.entries()) {
    const tokens = p.marked?.[i].map(t => t.highlight ? el('mark', '', t.part) : t.part) ?? [line]
    block.append(el('div', 'line', el('span', 'num', String(i + p.startLine)), el('code', '', ...tokens)))
  }
  if (p.truncated) block.append(el('p', '', p.truncated))
  if (p.href && /^https:\/\/github\.com\//.test(p.href)) {
    const link = el('a', '', 'Open on GitHub')
    link.href = p.href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    block.append(link)
  }
  return block
}

function highlight(i) {
  const others = group.places.map(other => Array.from(other.code[i]))
  const text = others[0]
  let a = 0, b = 0
  while (a < text.length && others.every(t => t[a] === text[a])) a++
  while (b < text.length - a && others.every(t => t.length > a + b && t.at(-1-b) === text.at(-1-b))) b++
  while (a && /\d/.test(text[a-1]) && others.some(t => /\d/.test(t[a]))) a--
  while (b && /\d/.test(text.at(-b)) && others.some(t => /\d/.test(t.at(-b-1)))) b--
  return p => {
    const chars = Array.from(p.code[i])
    const end = chars.length - b
    return el('div', 'line', el('span', 'num', String(p.startLine + i)), el('code', '',
      chars.slice(0, a).join(''), el('mark', '', chars.slice(a, end).join('')), chars.slice(end).join('')))
  }
}

function showReview() {
  const focus = focusLines(group)
  const part = group.type === 'partial'
  const title = classify(group)
  const heading = el('h1', '', title)
  if (part) heading.replaceChildren(el('span', 'accent', title.split(' ')[0]), title.slice(title.indexOf(' ')))
  const tag = part ? ' at base' : ''
  const match = kind(group)
  const subtitle = el('div', 'sub', `${match[0].toUpperCase()}${match.slice(1)}${tag} · ${group.lines} lines`)
  if (group.name) subtitle.append(` · ${group.name} · ${group.revision}`)
  const article = el('article', '', heading, subtitle)
  if (scan.groups.length > 1) {
    const all = button(`Group ${state().selected + 1} of ${scan.groups.length}`, () =>
      sheet('Choose a group', indexList()), 'quiet mobile')
    subtitle.append(all)
  }
  if (trial()) article.append(stepper())
  const message = !focus ? 'Compare the source ranges' : !focus.length ? 'Same text in every range' :
    focus.length === 1 ? 'One line differs now' : `${focus.length} lines differ now`
  const preview = focus?.length && focus.length <= 3 ? focus.map(highlight) : null
  const table = el('div', 'evidence', el('div', 'between caption',
    el('span', '', message), button('All source', toggleSources, 'quiet')))
  for (const [i, p] of group.places.entries()) {
    const entry = el('section', p.edited || p.new || p.role === 'Yours' ? 'origin' : '')
    const path = el('span', 'path', p.path, el('span', 'range', `:${p.startLine}–${p.endLine}`))
    const address = button(path, () => {
      setSource(entry, p, address.getAttribute('aria-expanded') === 'false')
      labelSources()
    }, 'address')
    address.setAttribute('aria-expanded', 'false')
    const row = el('div', 'row', el('div', 'identity', el('span', 'role', p.role), address))
    if (preview) row.append(el('div', 'delta', ...preview.map(line => line(p))))
    if (trial()) row.append(el('div', 'money'))
    if (part) row.append(choiceBar(p))
    entry.append(row)
    if (!focus || focus.length > 3 || (!focus.length && i === 0)) setSource(entry, p, true)
    table.append(entry)
  }
  article.append(table)
  article.append(el('p', 'guidance', guidance(group)))
  if (!part) article.append(choiceBar(group))
  const side = el('aside', '')
  if (scan.groups.length > 1) side.append(indexList())
  side.append(notePreview())
  work.append(el('div', 'layout', article, side))
  if (trial()) updateAmounts()
  labelSources()
}

function setSource(entry, p, open) {
  entry.querySelector('.address').setAttribute('aria-expanded', open)
  if (open && !entry.querySelector('.source')) entry.append(sourceCode(p))
  if (!open) entry.querySelector('.source')?.remove()
}

function allOpen() {
  return !work.querySelector('.address[aria-expanded=false]')
}

function labelSources() {
  work.querySelector('.caption button').textContent = allOpen() ? 'Fold source' : 'All source'
}

function toggleSources() {
  const open = !allOpen()
  work.querySelectorAll('.evidence section').forEach((entry, i) => setSource(entry, group.places[i], open))
  labelSources()
}

function indexList() {
  const list = el('div', 'index')
  const count = scan.groups.length
  const items = el('div', 'items')
  const label = el('h2', '', `${count} groups`)
  list.append(label)
  const render = (filter = '') => {
    items.replaceChildren()
    for (const [i, g] of scan.groups.entries()) {
      if (filter && ![g.name, kind(g), ...g.places.map(p => p.path)].join(' ').toLowerCase().includes(filter)) continue
      const path = g.name ? g.name + ' / ' + current(g).path : current(g).path
      const b = button(el('span', '', path), () => { if (dialog.open) dialog.close(); route(scan, i) }, 'jump', g === group)
      b.append(el('span', 'muted', indexLine(g)))
      items.append(b)
    }
    if (!items.childElementCount) items.append(el('p', '', 'No matching groups.'))
  }
  if (count > 6) {
    const search = el('input')
    search.type = 'search'
    search.placeholder = 'Find file or match type'
    search.setAttribute('aria-label', search.placeholder)
    search.oninput = () => { state().filter = search.value; render(search.value.toLowerCase()) }
    search.value = state().filter ?? ''
    list.append(search)
  }
  render(state().filter?.toLowerCase())
  list.append(items)
  return list
}

function indexLine(g) {
  const n = drafts.get(g)?.choices.size
  return classify(g) + (n ? ` · ${n} in note` : ` · ${g.lines} lines`)
}

function choiceBar(key) {
  const bar = el('div', 'choices')
  const label = key === group ? 'Group' : locationOf(key)
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', 'Propose for ' + label)
  bar.key = key
  const options = key === group ? ['Reuse', 'Keep separate'] : key.edited ? ['Revisit edit'] : ['Update', 'Keep']
  for (const text of options) {
    bar.append(button(text, () => {
      const note = noteFor(group)
      const last = note.choices.get(key)
      state().undo.push({ group, key, last })
      if (last === text) note.choices.delete(key)
      else note.choices.set(key, text)
      drafts.set(group, note)
      for (const b of bar.children) b.setAttribute('aria-pressed', b.textContent === note.choices.get(key))
      if (trial()) updateAmounts()
      refreshNote()
      say(`Draft for ${label}. ${note.choices.get(key) ?? 'Open question'}`)
    }, '', noteFor(group).choices.get(key) === text))
  }
  return bar
}

function undo() {
  const edit = state().undo.pop()
  if (!edit) return
  const { group: changed, key, last } = edit
  const note = noteFor(changed)
  if (last) note.choices.set(key, last)
  else note.choices.delete(key)
  if (changed !== group) route(scan, scan.groups.indexOf(changed))
  else {
    const bar = [...work.querySelectorAll('.choices')].find(b => b.key === key)
    for (const b of bar.children) b.setAttribute('aria-pressed', b.textContent === last)
    if (trial()) updateAmounts()
    refreshNote()
    const next = document.getElementById('undo')
    if (!next.disabled) next.focus({ preventScroll: true })
    else bar.firstChild.focus()
    say('Last proposal undone')
  }
}

function draftText() {
  const sections = [scan.html ? 'Default branch · snapshot' : `${scan.name} · ${scope(scan)}`]
  if (state().comment) sections.push(state().comment)
  for (const g of scan.groups) {
    const note = noteFor(g)
    if (g !== group && !note.choices.size && !scan.base) continue
    const lines = [titleOf(g)]
    if (g.type === 'partial') lines.push(guidance(g))
    if (g.name) lines.unshift(`${g.name} · ${g.revision}`)
    const focus = focusLines(g)
    const example = g === trialGroup()
    for (const p of g.places) {
      const choice = note.choices.get(p)
      const status = choice ?? (p.edited === false ? 'Review' : p.role)
      lines.push(`${status}  ${locationOf(p)}`)
      for (const i of focus && focus.length <= 3 ? focus : []) {
        lines.push(`  Line ${p.startLine + i} now  ${p.code[i].trim()}`)
        // A reported line can include unrelated code. Only the fixed example
        // has a known replacement, and even there the reader has to choose it.
        if (example && choice === 'Update')
          lines.push(`  Proposed  ${g.places.find(place => place.edited).code[i].trim()}`)
      }
      if (example) lines.push(`  ${days}d sample  ${fees(p).join(' · ')}`)
      if (p.href) lines.push(p.href)
    }
    if (note.choices.has(g)) {
      const files = new Set(g.places.map(p => p.path))
      lines.push(note.choices.get(g) + ' · ' + [...files].join(', '))
    }
    if (!state().comment?.trim() && [...note.choices.values()].some(c => c.startsWith('Keep')))
      lines.push('Open question — why should these stay different?')
    sections.push(lines.join('\n'))
  }
  return sections.join('\n\n')
}

function notePreview() {
  const undoButton = button('Undo', undo, 'quiet')
  undoButton.id = 'undo'
  undoButton.disabled = !state().undo.length
  const note = noteFor(group)
  const reason = el('textarea')
  reason.rows = 2
  reason.placeholder = 'Reason for this note…'
  reason.setAttribute('aria-label', 'Reason for the whole note')
  reason.value = state().comment ?? ''
  reason.oninput = () => { state().comment = reason.value }
  const lines = el('div', 'decisions')
  for (const [key, action] of note.choices)
    lines.append(el('div', '', el('strong', '', action + ' '), key === group ? 'this group' : locationOf(key)))
  if (!note.choices.size) lines.append(group.type === 'partial' ? 'Which places should change together?' : 'Should these share code?')
  const footer = el('div', 'note', el('div', 'between', el('h2', '', 'Draft only'), undoButton),
    lines, reason, button('Review note', showDraft, 'primary'))
  return footer
}

function refreshNote() {
  const former = work.querySelector('.note')
  if (former) former.replaceWith(notePreview())
  const selected = work.querySelector('.jump[aria-pressed=true] .muted')
  if (selected) selected.textContent = indexLine(group)
}

function showDraft() {
  const preview = el('pre', 'draft', draftText())
  preview.tabIndex = 0
  const copy = button('Copy note', async () => {
    try {
      await navigator.clipboard.writeText(preview.textContent)
      copy.textContent = 'Copied'
    } catch {
      const range = document.createRange()
      range.selectNodeContents(preview)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      copy.textContent = 'Selected · copy manually'
    }
  }, 'primary')
  sheet('Review note', el('p', 'muted', 'Only in this tab. Nothing sent or changed.'), preview, copy)
}

function stepper() {
  const step = (by, label) => {
    const b = button(by === -1 ? '−' : '+', () => { days += by; updateAmounts() })
    b.setAttribute('aria-label', label)
    return b
  }
  return el('div', 'between trial', el('span', '', 'Storage · sample'),
    el('div', 'stepper', step(-1, 'One day less'), el('output'), step(1, 'One day more')))
}

function fees(p) {
  const fee = rate => '$' + sample.fees[rate][days]
  const prices = [fee(!scan.html && p.path === sample.paths[0] ? 1 : 0)]
  if (!original && noteFor(trialGroup()).choices.get(p) === 'Update') prices.push(`Proposed ${fee(1)}`)
  return prices
}

function updateAmounts() {
  const root = dialog.open ? dialog : work
  const box = root.querySelector('.stepper')
  box.firstChild.disabled = days <= 1
  box.lastChild.disabled = days >= 10
  box.querySelector('output').textContent = days + (days === 1 ? ' day' : ' days')
  const money = root.querySelectorAll('.money')
  trialGroup().places.forEach((p, i) => {
    const [price, proposed] = fees(p)
    money[i].replaceChildren(price)
    if (proposed) money[i].append(el('small', '', proposed))
  })
}

function showTrial() {
  sheet('Storage fees', stepper(), ...trialGroup().places.map(p =>
    el('div', 'between fee', p.path, el('div', 'money'))))
  updateAmounts()
}

window.addEventListener('hashchange', visit)
window.addEventListener('keydown', e => {
  if (dialog.open || original || !group || e.target.matches('input, textarea, select')) return
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === 'z' && state().undo.length) {
    e.preventDefault()
    undo()
  }
})
visit()
