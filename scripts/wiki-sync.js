// scripts/wiki-sync.js
// Usage (from the repo root):
//   node scripts/wiki-dump.mjs   → copies every wiki article into wiki-dump/
//   node scripts/wiki-sync.js    → reads wiki-dump/pages.json, writes scripts/wiki-dump.sql
//
// Item pages are found by their infobox (Item, Ability or Currency), not by
// category: the wiki's categories miss many items. Auras that have no page of
// their own (Wave Defense, Leaderboard…) come from the "Obtainable Auras
// (Mobs / Quests)" page; those listed on the "Tributes" page get rarity Tribute.
// Only the image URLs still come from the wiki API (the dump has text only),
// 50 pages per request.

import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const WIKI_API = 'https://swordburst2.fandom.com/api.php'
const UA       = 'CrypTHub/1.0 wiki-sync (MediaWiki API reader; one request at a time)'
const DELAY_MS = 1000  // be polite with the wiki API
const DUMP     = resolve('wiki-dump/pages.json')
const OUT_FILE = resolve('scripts/wiki-dump.sql')

// Items, skills (Ability infobox) and currencies — not mobs or locations
const INFOBOX_RE   = /(?:Item|Ability|Currency)[_ ]infobox/
const AURAS_PAGE   = 'Obtainable Auras (Mobs / Quests)'
const TRIBUTES_PAGE = 'Tributes'

const sleep = ms => new Promise(r => setTimeout(r, ms))
let requests = 0

async function wikiGet(params) {
  if (requests++) await sleep(DELAY_MS)
  const url = WIKI_API + '?' + new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params })
  const res = await fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`Wiki answered HTTP ${res.status} — stopping, try again later`)
  const body = await res.json()
  if (body.error) throw new Error(`Wiki error ${body.error.code}: ${body.error.info}`)
  return body
}

// ── Infobox ───────────────────────────────────────────────────
function infoboxBlock(wikitext) {
  return findTemplates(wikitext, INFOBOX_RE)[0] || null
}

// Every "{{Name ...}}" block whose name matches nameRe, braces balanced
function findTemplates(wikitext, nameRe) {
  const blocks = []
  const re = new RegExp(String.raw`\{\{\s*(?:${nameRe.source})\s*[|}\n]`, 'gi')
  let m
  while ((m = re.exec(wikitext))) {
    let depth = 0, end = wikitext.length
    for (let i = m.index; i < wikitext.length; i++) {
      if (wikitext[i] === '{' && wikitext[i+1] === '{') { depth++; i++ }
      else if (wikitext[i] === '}' && wikitext[i+1] === '}') {
        if (--depth === 0) { end = i + 2; break }
        i++
      }
    }
    blocks.push(wikitext.slice(m.index, end))
    re.lastIndex = end
  }
  return blocks
}

// Splits a template on its top-level "|" like MediaWiki does, so both
// "|rarity=Tribute\n|level=310" and "rarity=Tribute|\nlevel=310" work,
// and a "|" inside [[link|text]] or {{template|arg}} never splits a field.
// Returns { key: raw value }, keys lowercased.
function templateFields(block) {
  const body = block
    .replace(/<gallery[^>]*>[\s\S]*?<\/gallery>/gi, '')
    .replace(/^\{\{[^|}]*/, '')   // "{{Item_infobox"
    .replace(/\}\}$/, '')

  const parts = []
  let depth = 0, cur = ''
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2)
    if (two === '{{' || two === '[[') { depth++; cur += two; i++; continue }
    if ((two === '}}' || two === ']]') && depth > 0) { depth--; cur += two; i++; continue }
    if (body[i] === '|' && depth === 0) { parts.push(cur); cur = ''; continue }
    cur += body[i]
  }
  parts.push(cur)

  const fields = {}
  for (const part of parts) {
    const m = part.match(/^\s*([^=]+?)\s*=([\s\S]*)$/)
    if (m) fields[m[1].toLowerCase().trim()] = m[2].trim()
  }
  return fields
}

// Wikitext → plain text: drops icons and templates, keeps link labels
function cleanValue(raw) {
  return String(raw || '')
    .replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, '')   // inline icons, e.g. the Vel icon in cost
    .replace(/\{\{[^|}][^}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/<[^>]+>/g, '').replace(/^\s*\*\s*/gm, '').replace(/\}\}/g, '').trim()
}

function parseInfobox(block) {
  const fields = {}
  for (const [k, raw] of Object.entries(templateFields(block))) {
    if (k === 'image' || k === 'name') continue
    const v = cleanValue(raw)
    if (v) fields[k] = v
  }
  return fields
}

// First image file named in the infobox: "<gallery>\nFoo.png | Icon",
// "|image=Foo.png" or "|image=[[File:Foo.png|...]]"
function infoboxImageFile(block) {
  const gallery = block.match(/\|\s*image\s*=\s*<gallery[^>]*>\s*\n?\s*(?:File:)?([^|\n<]+?\.(?:png|jpe?g|gif|webp))/i)
  if (gallery) return gallery[1].trim()
  const plain = block.match(/\|\s*image\s*=\s*(?:\[\[)?(?:File:)?([^|\]\n<]+?\.(?:png|jpe?g|gif|webp))/i)
  return plain ? plain[1].trim() : null
}

function extractNum(raw) {
  if (!raw) return null
  const cleanMatch = String(raw).match(/clean\s*:\s*([\d,]+)/i)
  const n = cleanMatch
    ? parseFloat(cleanMatch[1].replace(/,/g, ''))
    : parseFloat(String(raw).replace(/,/g, ''))
  return isNaN(n) ? null : n
}
function extractMax(raw) {
  if (!raw) return null
  const m = String(raw).match(/max\s*:\s*([\d,]+)/i)
  return m ? parseFloat(m[1].replace(/,/g, '')) : null
}
function find(fields, ...keys) {
  for (const k of keys) if (fields[k] != null && fields[k] !== '') return fields[k]
  return null
}

function toItem(title, fields) {
  const dmgRaw  = find(fields, 'dmg', 'damage', 'base damage')
  const defRaw  = find(fields, 'def', 'defense', 'defence')
  const critRaw = find(fields, 'critical', 'crit', 'crit chance')
  return {
    name:          title,
    image_url:     null,
    type:          find(fields, 'type', 'weapon type', 'item type'),
    level:         extractNum(find(fields, 'level', 'lvl', 'required level')),
    rarity:        find(fields, 'rarity'),
    damage_clean:  extractNum(dmgRaw),
    damage_max:    extractMax(dmgRaw),
    defense_clean: extractNum(defRaw),
    defense_max:   extractMax(defRaw),
    critical:      critRaw ? (String(critRaw).includes('%') ? critRaw : critRaw + '%') : null,
    source:        find(fields, 'obtain', 'source', 'drop'),
    cost:          find(fields, 'cost'),
    abilities:     find(fields, 'abilities', 'ability', 'passive'),
  }
}

// ── Auras without a page of their own ────────────────────────
// Each aura on the "Obtainable Auras" page is a {{Drop Aura Gallery}} card:
// title, page, icon, drop, chance, body=yes. Cards whose aura already has an
// item page are skipped: the item page has the full stats.
function galleryAuras(pagesByTitle, knownNames) {
  const text = (pagesByTitle.get(AURAS_PAGE) || '').replace(/<!--[\s\S]*?-->/g, '')
  const auras = []
  for (const block of findTemplates(text, /Drop Aura Gallery/)) {
    const f     = templateFields(block)
    const title = cleanValue(f.title)
    const name  = cleanValue(f.page) || title
    if (!name || [name, title, title + ' Aura'].some(n => knownNames.has(n))) continue
    const drop   = cleanValue(f.drop)
    const chance = cleanValue(f.chance)
    auras.push({
      item: {
        ...toItem(name, {}),
        type:   /^yes$/i.test(cleanValue(f.body)) ? 'Body Aura' : 'Aura',
        source: drop && chance ? `${drop} (${chance})` : drop || null,
      },
      icon: cleanValue(f.icon).replace(/^(?:File|Image):/i, '') || null,
    })
    knownNames.add(name)
  }
  return auras
}

// Names listed on the "Tributes" page: link targets, link labels, {{ItemIcon|X}}
function tributeNames(pagesByTitle) {
  const text  = pagesByTitle.get(TRIBUTES_PAGE) || ''
  const names = new Set()
  for (const m of text.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g)) {
    names.add(m[1].trim())
    if (m[2]) names.add(m[2].trim())
  }
  for (const m of text.matchAll(/\{\{\s*ItemIcon\s*\|\s*([^|}]+)/gi)) names.add(m[1].trim())
  return names
}

// ── Images (the only part that still needs the API) ──────────
// 1. The page's own image (pageimages), 50 pages per request
// 2. Otherwise the infobox's first file, 50 files per request
async function resolveImages(items, imageFiles) {
  const byTitle = new Map(items.map(i => [i.name, i]))
  const titles  = [...byTitle.keys()]

  for (let i = 0; i < titles.length; i += 50) {
    const d = await wikiGet({ action: 'query', prop: 'pageimages', pithumbsize: '200', pilimit: 'max', titles: titles.slice(i, i + 50).join('|') })
    for (const p of d.query?.pages || []) {
      const item = byTitle.get(p.title)
      if (item && p.thumbnail?.source) item.image_url = p.thumbnail.source
    }
    process.stdout.write(`\r  🖼  page images: ${Math.min(i + 50, titles.length)}/${titles.length}`)
  }
  console.log('')

  const missing = items.filter(i => !i.image_url && imageFiles.get(i.name))
  const files   = [...new Set(missing.map(i => imageFiles.get(i.name)))]
  const urls    = new Map()
  for (let i = 0; i < files.length; i += 50) {
    const d = await wikiGet({ action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '200', titles: files.slice(i, i + 50).map(f => 'File:' + f).join('|') })
    const norm = new Map((d.query?.normalized || []).map(n => [n.to, n.from]))
    for (const p of d.query?.pages || []) {
      const url = p.imageinfo?.[0]?.thumburl || p.imageinfo?.[0]?.url
      if (!url) continue
      urls.set(p.title, url)
      if (norm.has(p.title)) urls.set(norm.get(p.title), url)
    }
  }
  for (const item of missing) {
    const f = imageFiles.get(item.name)
    item.image_url = urls.get('File:' + f) || urls.get('File:' + f.replace(/_/g, ' ')) || null
  }
  console.log(`  🖼  infobox images: ${missing.filter(i => i.image_url).length}/${missing.length} found`)
}

// ── SQL ───────────────────────────────────────────────────────
const COLS = ['name', 'image_url', 'type', 'level', 'rarity',
              'damage_clean', 'damage_max', 'defense_clean', 'defense_max',
              'critical', 'source', 'cost', 'abilities']

function sqlVal(v) {
  if (v === null || v === undefined) return 'NULL'
  return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function toSqlRow(item) {
  return `INSERT INTO wiki_items (${COLS.join(', ')}) VALUES (${COLS.map(c => sqlVal(item[c])).join(', ')})
  ON DUPLICATE KEY UPDATE
    image_url=VALUES(image_url), type=VALUES(type), level=VALUES(level),
    rarity=VALUES(rarity), damage_clean=VALUES(damage_clean), damage_max=VALUES(damage_max),
    defense_clean=VALUES(defense_clean), defense_max=VALUES(defense_max),
    critical=VALUES(critical), source=VALUES(source), cost=VALUES(cost),
    abilities=VALUES(abilities), updated_at=CURRENT_TIMESTAMP;`
}

// ── Main ──────────────────────────────────────────────────────
async function main() {
  if (!existsSync(DUMP)) {
    console.error(`❌ ${DUMP} not found — run first: node scripts/wiki-dump.mjs`)
    process.exit(1)
  }
  const dump = JSON.parse(readFileSync(DUMP, 'utf8'))
  const ageH = Math.round((Date.now() - new Date(dump.dumped)) / 3600000)
  console.log(`📂 Wiki dump: ${dump.pages.length} pages, made ${dump.dumped} (${ageH} h ago)`)
  if (ageH > 24) console.log('   ⚠ older than a day — rerun node scripts/wiki-dump.mjs for the latest items')

  const items = [], imageFiles = new Map()
  for (const page of dump.pages) {
    const block = infoboxBlock(page.wikitext || '')
    if (!block) continue
    const item = toItem(page.title, parseInfobox(block))
    items.push(item)
    const file = infoboxImageFile(block)
    if (file) imageFiles.set(item.name, file)
  }
  console.log(`📦 ${items.length} item pages (Item / Ability / Currency infobox)`)

  const pagesByTitle = new Map(dump.pages.map(p => [p.title, p.wikitext || '']))
  const auras = galleryAuras(pagesByTitle, new Set(items.map(i => i.name)))
  const tributes = tributeNames(pagesByTitle)
  for (const { item, icon } of auras) {
    if (tributes.has(item.name)) item.rarity = 'Tribute'
    items.push(item)
    if (icon) imageFiles.set(item.name, icon)
  }
  console.log(`✨ ${auras.length} auras from "${AURAS_PAGE}" without a page of their own: ` +
              auras.map(a => a.item.name + (a.item.rarity ? ` [${a.item.rarity}]` : '')).join(', '))

  await resolveImages(items, imageFiles)

  const sql = ['SET NAMES utf8mb4;', 'SET foreign_key_checks = 0;', '',
               ...items.map(toSqlRow), '', 'SET foreign_key_checks = 1;', '']
  writeFileSync(OUT_FILE, sql.join('\n'), 'utf8')

  const noImage = items.filter(i => !i.image_url)
  console.log(`\n✅ Done — ${items.length} items written, ${noImage.length} without image (${requests} API requests)`)
  if (noImage.length) console.log('   No image: ' + noImage.map(i => i.name).join(', '))
  console.log(`📄 File: ${OUT_FILE}`)
  console.log('   → Then: node scripts/wiki-fix.js, and import via phpMyAdmin')
}

main().catch(e => { console.error('❌ ' + (e?.message || e)); process.exit(1) })
