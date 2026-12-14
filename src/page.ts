import { type Cluster, isLoose, kindName, type Place } from './clusters';

export type RepoReport = { name: string; url: string | null; branch: string; rev: string; files: number; texts: Map<string, string>; clusters: Cluster[] };

const MAX_LINES = 20;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Token indexes in each copy that differ from the first copy; empty when the copies don't line up token for token. */
function differences(cluster: Cluster): Set<number>[] {
  const places = cluster.places;
  const reference = places[0]?.tokens ?? [];
  const sets = places.map(() => new Set<number>());
  places.forEach((place, i) => {
    if (i === 0 || isLoose(cluster) || place.tokens.length !== reference.length) return;
    place.tokens.forEach((token, k) => {
      if (token.exact !== reference[k]?.exact) {
        sets[i]?.add(k);
        sets[0]?.add(k);
      }
    });
  });
  return sets;
}

function lineOffsets(text: string): number[] {
  const offsets = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) offsets.push(i + 1);
  return offsets;
}

function codeOf(text: string, place: Place, marked: Set<number>): string {
  const offsets = lineOffsets(text);
  const shownEnd = Math.min(place.endLine, place.startLine + MAX_LINES - 1);
  const from = offsets[place.startLine - 1] ?? 0;
  const to = (offsets[shownEnd] ?? text.length + 1) - 1;
  let html = '';
  let pos = from;
  place.tokens.forEach((token, k) => {
    if (!marked.has(k) || token.start < pos || token.end > to) return;
    html += esc(text.slice(pos, token.start)) + `<mark>${esc(token.exact)}</mark>`;
    pos = token.end;
  });
  html += esc(text.slice(pos, to));
  const lines = html.split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)?.[0].length ?? 0));
  const more = place.endLine > shownEnd ? `<span class="more">+${place.endLine - shownEnd} more lines</span>` : '';
  return lines.map((l) => l.slice(indent)).join('\n') + more;
}

function placeLink(repo: RepoReport, place: Place): string {
  const label = `${esc(place.path)}:${place.startLine}-${place.endLine}`;
  if (!repo.url) return label;
  return `<a href="${repo.url}/blob/${repo.rev}/${place.path.split('/').map(encodeURIComponent).join('/')}#L${place.startLine}-L${place.endLine}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

function group(repo: RepoReport, cluster: Cluster, index: number, slug: string): string {
  const marks = differences(cluster);
  const copies = cluster.places
    .map((place, i) => {
      const text = repo.texts.get(place.path) ?? '';
      return `<li><div class="where">${placeLink(repo, place)}</div><pre><code>${codeOf(text, place, marks[i] ?? new Set())}</code></pre></li>`;
    })
    .join('');
  return `<details class="grp" id="${slug}-${index + 1}"><summary><span class="sq ${cluster.kind}"></span><b>#${index + 1} ${kindName(cluster.kind)} copy</b> · ${cluster.lines} lines · ${cluster.places.length} places<span class="first">${esc(cluster.places[0]?.path ?? '')}</span></summary><ol class="copies">${copies}</ol></details>`;
}

/** One anchor per repo. A repeated name gets `_2` and on, which no name or group anchor can produce. */
function slugs(repos: RepoReport[]): string[] {
  const used = new Set<string>();
  return repos.map((repo) => {
    const base = repo.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}_${n}`;
    used.add(slug);
    return slug;
  });
}

function section(repo: RepoReport, slug: string): string {
  const tiles = repo.clusters
    .map((c, i) => `<a class="tile ${c.kind}" href="#${slug}-${i + 1}" title="${kindName(c.kind)} copy, ${c.lines} lines, ${c.places.length} places">${i + 1}</a>`)
    .join('');
  const body = repo.clusters.length === 0 ? '<p class="cap">No copies.</p>' : `<div class="tiles">${tiles}</div><details class="list"><summary>${repo.clusters.length === 1 ? "The group" : `All ${repo.clusters.length} groups`}</summary>${repo.clusters.map((c, i) => group(repo, c, i, slug)).join('')}</details>`;
  return `<section id="${slug}"><h2>${esc(repo.name)} <span class="cnt">${repo.clusters.length}</span></h2><p class="cap">${esc(repo.branch)} at ${repo.rev.slice(0, 7)}, ${repo.files} files</p>${body}</section>`;
}

export function renderPage(repos: RepoReport[], generated: Date): string {
  const all = repos.flatMap((r) => r.clusters);
  const count = (kind: Cluster['kind']): number => all.filter((c) => c.kind === kind).length;
  const max = Math.max(1, ...repos.map((r) => r.clusters.length));
  const anchors = slugs(repos);
  const bars = repos
    .map((r, i) => {
      const width = (kind: Cluster['kind']): string => `width:${(r.clusters.filter((c) => c.kind === kind).length / max) * 100}%`;
      return `<li><a class="bar" href="#${anchors[i]}"><span class="bn">${esc(r.name)}</span><span class="track"><span class="identical" style="${width('identical')}"></span><span class="nearly_identical" style="${width('nearly_identical')}"></span><span class="loosely_similar" style="${width('loosely_similar')}"></span></span><span class="bv">${r.clusters.length}</span></a></li>`;
    })
    .join('');
  const date = generated.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const title = repos.length === 1 ? `Copied code in ${repos[0]?.name}` : `Copied code in ${repos.length} repos`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="icon" href="https://files.sudx.io/icons/review.svg"><link rel="apple-touch-icon" href="https://files.sudx.io/icons/review-180.png"><style>
:root{--bg:#000;--fg:#fff;--mute:#8e8e93;--line:rgb(255 255 255 / 12%);--gray:#636366;--yellow:#ffd60a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:40rem;margin:0 auto;padding:18px 14px 40px}h1{font-size:22px;font-weight:600;margin:0 0 4px}.sub,.cap{font-size:12px;color:var(--mute);margin:0 0 12px}
h2{font-size:15px;font-weight:600;margin:28px 0 2px}.cnt{color:var(--mute);font-weight:400}a{color:inherit}
.nums{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:4px 0 16px}.n{font-size:26px;font-weight:600}.nl{font-size:11px;color:var(--mute)}
ul,ol{list-style:none;margin:0;padding:0}.bar{display:grid;grid-template-columns:9.5rem 1fr 2rem;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px;text-decoration:none}
.bn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.track{display:flex;height:10px}.bv{text-align:right}
.identical{background:var(--fg);color:#000}.nearly_identical{background:var(--gray);color:#fff}.loosely_similar{box-shadow:inset 0 0 0 1px var(--gray);color:var(--fg)}
.legend{font-size:11px;color:var(--mute);margin:8px 0 0;display:flex;flex-wrap:wrap;gap:6px 14px}.legend i{display:inline-block;width:8px;height:8px;margin-right:5px;vertical-align:middle}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(34px,1fr));gap:4px;margin:6px 0 10px}.tile{display:flex;align-items:center;justify-content:center;height:30px;border-radius:5px;font-size:12px;text-decoration:none}
.grp{border-bottom:1px solid var(--line);padding:6px 0}.grp summary{cursor:pointer;font-size:13px;list-style:none}.grp summary::-webkit-details-marker{display:none}
.sq{display:inline-block;width:8px;height:8px;margin-right:7px;vertical-align:1px}
.first{display:block;margin-left:15px;color:var(--mute);font:11.5px ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.copies li{margin:8px 0 0}.where{font:11.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
pre{margin:4px 0 0;padding:8px 10px;background:#111;border:1px solid var(--line);border-radius:8px;overflow-x:auto;font:11.5px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#d1d1d6}
mark{background:rgb(255 214 10 / 25%);color:var(--yellow);border-radius:2px}.more{display:block;color:var(--mute);margin-top:2px}
details.list>summary{cursor:pointer;font-size:12px;color:var(--mute);margin:2px 0 4px}details.src{margin-top:28px;font-size:12px;color:var(--mute)}
@media(max-width:600px){pre{white-space:pre-wrap;overflow-wrap:anywhere}}
@media(pointer:coarse){.tiles{grid-template-columns:repeat(auto-fill,minmax(44px,1fr))}.tile{height:44px}.grp summary,details.list>summary{padding:12px 0}}
</style></head><body><main>
<h1>${esc(title)}</h1>
<p class="sub">Each repo's default branch, ${esc(date)}. Tests and generated files left out.</p>
<div class="nums"><div><div class="n">${all.length}</div><div class="nl">copy groups</div></div><div><div class="n">${count('identical')}</div><div class="nl">identical copies</div></div><div><div class="n">${count('nearly_identical')}</div><div class="nl">nearly identical copies</div></div><div><div class="n">${count('loosely_similar')}</div><div class="nl">loosely similar copies</div></div></div>
${repos.length > 1 ? `<ul>${bars}</ul>` : ''}
<div class="legend"><span><i class="identical"></i>identical copy</span><span><i class="nearly_identical"></i>nearly identical copy: names or values differ</span><span><i class="loosely_similar"></i>loosely similar copy: shares half its code, listed last; merge only when simpler</span><span><i style="background:rgb(255 214 10 / 45%)"></i>differs between copies</span></div>
${repos.map((r, i) => section(r, anchors[i] ?? '')).join('')}
<details class="src"><summary>Source</summary><p>nicoslop page, reading each repo's committed default branch (not its working tree), ranked by copied size times extra copies, loosely similar groups last. Links open the exact lines at that commit on GitHub.</p></details>
</main><script>
function openTarget(){var el=document.getElementById(location.hash.slice(1));if(!el||el.tagName!=='DETAILS')return;for(var d=el;d;d=d.parentElement)if(d.tagName==='DETAILS')d.open=true;el.scrollIntoView();}
window.addEventListener('hashchange',openTarget);openTarget();
document.addEventListener('click',function(e){var a=e.target.closest('a[href^="#"]');if(a&&a.hash===location.hash)openTarget();});
</script></body></html>`;
}
