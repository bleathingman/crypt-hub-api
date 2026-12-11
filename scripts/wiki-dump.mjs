/**
 * Copie les articles du wiki SwordBurst 2 sur le disque.   node wiki-dump.mjs
 *
 * Passe par l'API officielle du wiki (api.php), faite pour les programmes,
 * et pas par les pages HTML (que Fandom refuse aux programmes : erreur 402).
 * Se presente honnetement, une requete a la fois avec une pause,
 * et s'arrete au premier refus au lieu de le contourner.
 *
 * Resultat dans ./wiki-dump :
 *   pages/<Titre>.wiki   le texte source de chaque article
 *   pages.json           tous les articles : titre, derniere modif, texte
 *   index.txt            la liste des titres
 *
 * Le texte du wiki est sous licence CC BY-SA : citer "SwordBurst 2 Wiki".
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const API = 'https://swordburst2.fandom.com/api.php'
const UA = 'SB2-wikidump/1.0 (MediaWiki API reader; one request at a time)'
const PAUSE_MS = 1500
const OUT = resolve(process.cwd(), 'wiki-dump')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let requests = 0

async function api(params) {
  if (requests++) await sleep(PAUSE_MS)
  const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params })}`
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) {
    console.log(`\n  [ARRET] Le wiki a repondu ${res.status}. On ne force pas : reessaie plus tard.\n`)
    process.exit(1)
  }
  const body = await res.json()
  if (body.error) {
    console.log(`\n  [ARRET] ${body.error.code} : ${body.error.info}\n`)
    process.exit(1)
  }
  return body
}

// 1. Tous les titres d'articles (sans les redirections).
const titles = []
let from = {}
do {
  const page = await api({ action: 'query', list: 'allpages', apnamespace: '0', apfilterredir: 'nonredirects', aplimit: 'max', ...from })
  titles.push(...page.query.allpages.map((p) => p.title))
  from = page.continue ? { apcontinue: page.continue.apcontinue } : null
  process.stdout.write(`\r  titres : ${titles.length}`)
} while (from)
console.log('')

// 2. Leur texte, 50 par requete (le maximum de l'API).
mkdirSync(`${OUT}/pages`, { recursive: true })
const pages = []
const safe = (t) => t.replace(/[<>:"/\\|?*]/g, '_')
for (let i = 0; i < titles.length; i += 50) {
  const batch = await api({
    action: 'query',
    prop: 'revisions',
    rvprop: 'content|timestamp',
    rvslots: 'main',
    titles: titles.slice(i, i + 50).join('|'),
  })
  for (const p of batch.query.pages) {
    const rev = p.revisions?.[0]
    if (!rev) continue
    const text = rev.slots.main.content
    pages.push({ title: p.title, edited: rev.timestamp, wikitext: text })
    writeFileSync(`${OUT}/pages/${safe(p.title)}.wiki`, text)
  }
  process.stdout.write(`\r  pages : ${pages.length}/${titles.length}`)
}
console.log('')

pages.sort((a, b) => a.title.localeCompare(b.title))
writeFileSync(`${OUT}/pages.json`, JSON.stringify({ source: 'https://swordburst2.fandom.com', license: 'CC BY-SA', dumped: new Date().toISOString(), pages }, null, 1))
writeFileSync(`${OUT}/index.txt`, pages.map((p) => p.title).join('\n') + '\n')
console.log(`\n=== ${pages.length} pages copiees dans wiki-dump/ (${requests} requetes) ===\n`)
