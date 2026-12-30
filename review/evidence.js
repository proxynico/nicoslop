// Use only literal line equality. A positional comparison cannot align insertions.
export function focusLines(group) {
  const blocks = group.places.map(p => p.code)
  const first = blocks[0]
  if (group.kind === 'loosely_similar' || group.places.some(p => p.truncated) ||
      blocks.some(code => code.length !== first.length)) return null
  const indices = []
  for (let i = 0; i < first.length; i++) {
    if (blocks.some(code => code[i] !== first[i])) indices.push(i)
  }
  return indices
}

export function guidance(group) {
  if (group.kind === 'loosely_similar') return 'Merge only if sharing makes the code simpler.'
  if (group.type === 'partial') return 'Check which places need the edit. Consider one shared function with separate rules.'
  return 'Reuse or merge the copies where they do the same job.'
}

export function locationOf(p) {
  return `${p.path}:${p.startLine}-${p.endLine}`
}

export function classify(group) {
  const { kind, type, places } = group
  if (kind === 'loosely_similar') return 'Advisory only'
  if (type === 'partial') return `${places.filter(p => p.edited).length} of ${places.length} places edited`
  if (type === 'added') return 'New copy'
  if (type === 'like') return 'Found in this checkout'
  return `${places.length} places`
}

export function scope(scan) {
  const count = scan.files + (scan.files === 1 ? ' file' : ' files')
  if (scan.base) return `Working tree vs ${scan.base} · ${count}`
  const q = scan.query
  if (q) return `${q.startLine ? locationOf(q) : q.path} · ${count}`
  return `Working tree · ${count} · ${scan.groups.length} of ${scan.total} groups`
}

export function outcome(scan) {
  if (scan.tooSmall) return 'Too small to compare. Include more code.'
  if (!scan.files) return 'Nothing checked. No eligible files to compare.'
  if (scan.query) return 'No matching stretches found.'
  return scan.base ? 'No copies flagged in this change.' : 'No copy groups found.'
}

export function titleOf(group) {
  const when = group.type === 'partial' ? ' at base' : ''
  return classify(group) + ' · ' + group.kind.replaceAll('_', ' ') + when
}
