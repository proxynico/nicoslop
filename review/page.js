// Read the *one* native snapshot. Never substitute a fresh working-tree scan.
export function fromPage(html) {
  // The native excerpt stops just before the last LF. On Windows that
  // leaves a CR which the HTML parser would turn into an extra line.
  const normalized = html.replace(/\r(?=<\/code>|<span class="more">)/g, '')
  const doc = new DOMParser().parseFromString(normalized, 'text/html')
  const groups = [], repos = []
  for (const section of doc.querySelectorAll('main > section')) {
    const name = section.querySelector('h2').firstChild.textContent.trimEnd()
    const revision = section.querySelector('.cap').textContent
    const count = Number(section.querySelector('.cnt').textContent)
    repos.push({ name, revision, count })
    const entries = section.querySelectorAll('.grp')
    if (count !== entries.length) throw Error('Incomplete group list')
    for (const entry of entries) {
      const kind = ['identical', 'nearly_identical', 'loosely_similar'].find(k =>
        entry.querySelector('.sq').classList.contains(k))
      const [, lines, size] = entry.querySelector('summary').textContent.match(/· (\d+) lines · (\d+) places/)
      const places = Array.from(entry.querySelectorAll('.copies li'), li => {
        const [, path, start, end] = li.querySelector('.where').textContent.match(/^([\s\S]+):(\d+)-(\d+)$/)
        const href = li.querySelector('.where a')?.getAttribute('href')
        const code = li.querySelector('code')
        const more = code.querySelector('.more')
        if (more) more.remove()
        const preview = code.textContent.split('\n')
        if (preview.length !== Math.min(20, Number(end) - Number(start) + 1)) throw Error('Incomplete source')
        // Preserve the native token marks even for truncated and unequal previews.
        const marked = [[]]
        for (const node of code.childNodes) {
          node.textContent.split('\n').forEach((part, i) => {
            if (i) marked.push([])
            marked.at(-1).push({ part, highlight: node.nodeName === 'MARK' })
          })
        }
        return { path, startLine: Number(start), endLine: Number(end), role: 'Committed', href,
          code: preview, marked, truncated: more?.textContent }
      })
      if (!kind || places.length !== Number(size)) throw Error('Incomplete group')
      groups.push({ kind, lines: Number(lines), places, name, revision, type: 'page', id: entry.id })
    }
  }
  if (!repos.length || groups.length !== Number(doc.querySelector('.nums .n').textContent)) throw Error('Unknown report')
  return { repos, groups }
}
