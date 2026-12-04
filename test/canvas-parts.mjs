// Suite V — Canvas parts. A page that draws things without elements of their
// own (a grid on a canvas) marks the drawing element with `data-nudge-parts` and
// answers `groundworks-nudge:part-request` with the part at a point, or with
// where a known part is now. The fixture draws a three-column grid on one
// canvas that scrolls its rows internally, as Glide does. Proves: hovering a
// cell highlights the cell, not the canvas; a click marks the cell and the
// nudge carries its id, label and text with the host's selector; after the grid
// scrolled inside its canvas the nudge names where the cell is now; Shift
// collects several cells; a point without a part falls back to the element; the
// inbox file names the part. Own bridge on side port 4784, page server 5199.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXT = process.env.NUDGE_EXT || path.join(HERE, '../extension')
const STORE = '/tmp/nudge-parts-store'
const PORT = 4784, PAGE = 5199
fs.rmSync(STORE, { recursive: true, force: true })
const B = `http://localhost:${PORT}`
const sleep = ms => new Promise(r => setTimeout(r, ms))

const HTML = `<!doctype html><html><head><meta charset=utf8><style>
  body{margin:0;font-family:sans-serif;padding:60px}
  #grid{position:relative;width:300px;height:200px;border:1px solid #999}
  canvas{display:block}
</style></head><body>
<h1 id="title">Auslegung</h1>
<div id="grid" class="sheet" data-nudge-parts><canvas id="c" width="300" height="200"></canvas></div>
<script>
  const COLS = ['A', 'B', 'C'], W = 100, H = 40, HEAD = 40, ROWS = 20
  let offset = 0 // rows scrolled inside the canvas
  const text = (col, row) => col === 0 ? 'Größe ' + row : col === 1 ? String(row * 10) : 'kW'
  function paint() {
    const g = document.getElementById('c').getContext('2d')
    g.clearRect(0, 0, 300, 200); g.font = '13px sans-serif'
    COLS.forEach((c, i) => g.fillText(c, i * W + 8, 25))
    for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) g.fillText(text(c, r + 1 + offset), c * W + 8, HEAD + r * H + 25)
  }
  const grid = document.getElementById('grid')
  function rectOf(col, row) {
    const box = grid.querySelector('canvas').getBoundingClientRect()
    return { left: box.left + col * W, top: box.top + HEAD + (row - 1 - offset) * H, width: W, height: H }
  }
  function partOf(col, row) {
    const id = COLS[col] + row
    return { id, label: id + ' · ' + text(0, row), text: text(col, row), rect: rectOf(col, row) }
  }
  window.__requests = 0
  grid.addEventListener('groundworks-nudge:part-request', (e) => {
    window.__requests++
    const q = JSON.parse(e.detail)
    let part = null
    if (typeof q.id === 'string') {
      const m = /^([A-C])(\\d+)$/.exec(q.id)
      if (m) part = partOf(COLS.indexOf(m[1]), Number(m[2]))
    } else {
      const box = grid.querySelector('canvas').getBoundingClientRect()
      const x = q.x - box.left, y = q.y - box.top
      if (y >= HEAD && x >= 0 && x < 300 && y < 200) part = partOf(Math.floor(x / W), Math.floor((y - HEAD) / H) + 1 + offset)
    }
    grid.dispatchEvent(new CustomEvent('groundworks-nudge:part', { detail: part ? JSON.stringify(part) : '' }))
  })
  window.scrollRows = (n) => { offset += n; paint() }
  paint()
</script></body></html>`

const pageSrv = http.createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(HTML) }).listen(PAGE)
const bridge = spawn('node', [path.join(HERE, '../bridge/bridge.mjs')], { env: { ...process.env, NUDGE_STORE: STORE, NUDGE_PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit'] })
async function up() { for (let i = 0; i < 30; i++) { await sleep(150); try { if ((await (await fetch(`${B}/.identity`)).json()).store === STORE) return true } catch {} } return false }
let ctx
const cleanup = async () => { try { await ctx?.close() } catch {} try { bridge.kill() } catch {} try { pageSrv.close() } catch {} }
let failed = 0
const fail = (m) => { console.error('FAIL:', m); failed++ }
const pass = (m) => console.log('PASS', m)
const readPins = () => { try { return JSON.parse(fs.readFileSync(path.join(STORE, 'store.json'), 'utf8')).pins } catch { return [] } }
async function nextPin(count) {
  for (let i = 0; i < 120; i++) { const pins = readPins(); if (pins.length >= count) return pins[count - 1]; await sleep(100) }
  return null
}
const near = (a, b) => Math.abs(a - b) < 1.5

try {
  if (!await up()) throw new Error('bridge did not start')
  ctx = await chromium.launchPersistentContext('', { headless: process.env.NUDGE_HEADLESS === '1', channel: 'chromium', viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] })
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 })
  await sw.evaluate(p => chrome.storage.local.set({ nudgePort: p }), PORT)
  const p = await ctx.newPage()
  await p.goto(`http://localhost:${PAGE}/`, { waitUntil: 'domcontentloaded' })
  await p.locator('.pill .status').waitFor({ timeout: 15000 }); await sleep(700)

  const q = (expr) => p.evaluate(expr)
  const box = await q(`(() => { const r = document.getElementById('c').getBoundingClientRect(); return { x: r.x, y: r.y } })()`)
  // the centre of a cell in the visible grid: column 0..2, visible row 1..4
  const cell = (col, row) => ({ x: box.x + col * 100 + 50, y: box.y + 40 + (row - 1) * 40 + 20 })
  const hl = () => q(`(() => { const h = document.getElementById('__groundworks-nudge-host').shadowRoot.querySelector('.hl'); return { on: h.classList.contains('on'), left: parseFloat(h.style.left), top: parseFloat(h.style.top), width: parseFloat(h.style.width), height: parseFloat(h.style.height), chip: h.querySelector('.chip').textContent } })()`)
  const meta = () => q(`document.getElementById('__groundworks-nudge-host').shadowRoot.querySelector('.meta').textContent`)

  // ---------- V1: hovering a cell highlights the cell, not the canvas ----------
  {
    await p.keyboard.press('p'); await sleep(200)
    const c = cell(1, 2)
    await p.mouse.move(c.x - 5, c.y - 5); await p.mouse.move(c.x, c.y); await sleep(250)
    const h = await hl()
    if (!h.on || !near(h.left, box.x + 100) || !near(h.top, box.y + 80) || !near(h.width, 100) || !near(h.height, 40)) fail(`V1: highlight ${JSON.stringify(h)}`)
    else if (h.chip !== 'B2 · Größe 2') fail(`V1: chip ${h.chip}`)
    else pass('V1 hovering a canvas cell highlights the cell with its label')
  }

  // ---------- V2 + V3: a click marks the cell; the nudge names where it is now ----------
  {
    const c = cell(1, 2)
    await p.mouse.click(c.x, c.y); await sleep(300)
    const m = await meta()
    if (!m.startsWith('B2 · Größe 2')) fail(`V2: composer meta ${m}`)
    await p.keyboard.type('Wert prüfen')
    await q('scrollRows(1)'); await sleep(100) // the grid scrolls inside its canvas
    await p.keyboard.press('Enter')
    const pin = await nextPin(1)
    const t = pin?.target
    if (JSON.stringify(t?.part) !== JSON.stringify({ id: 'B2', label: 'B2 · Größe 2', text: '20' })) fail(`V2: part ${JSON.stringify(t?.part)}`)
    else if (!/grid|sheet/.test(t.selector || '') || t.innerText !== '20') fail(`V2: host selector or text ${JSON.stringify({ selector: t.selector, innerText: t.innerText })}`)
    else pass('V2 a click marks the cell; the nudge carries its id, label and text with the host selector')
    if (!near(t?.rect?.y, box.y + 40) || !near(t?.rect?.h, 40)) fail(`V3: rect after internal scroll ${JSON.stringify(t?.rect)}`)
    else pass('V3 after the grid scrolled inside its canvas the nudge names where the cell is now')
    const md = fs.readFileSync(path.join(STORE, 'inbox', `${pin.id}.md`), 'utf8')
    if (!md.includes('- part: `B2` — B2 · Größe 2 ("20")')) fail(`V6: inbox file\n${md}`)
    else pass('V6 the inbox file names the part')
    await q('scrollRows(-1)')
  }

  // ---------- V4: Shift collects several cells ----------
  {
    await p.keyboard.press('p'); await sleep(200)
    const a = cell(2, 3), b = cell(0, 1) // the composer opens right of the first mark
    await p.mouse.click(a.x, a.y); await sleep(250)
    await p.keyboard.down('Shift'); await p.mouse.click(b.x, b.y); await p.keyboard.up('Shift'); await sleep(250)
    await p.keyboard.type('beide')
    await p.keyboard.press('Enter')
    const pin = await nextPin(2)
    const ids = pin?.targets?.map(t => t.part?.id).join()
    if (ids !== 'C3,A1') fail(`V4: targets ${JSON.stringify(pin?.targets?.map(t => t.part))}`)
    else pass('V4 Shift collects several cells as one mark')
  }

  // ---------- V5: a point without a part falls back to the element ----------
  {
    await p.keyboard.press('p'); await sleep(200)
    await p.mouse.click(box.x + 150, box.y + 20); await sleep(250) // the header row has no part
    await p.keyboard.type('Kopf')
    await p.keyboard.press('Enter')
    const pin = await nextPin(3)
    if (pin?.target?.part || !/canvas|#c/.test(pin?.target?.selector || '')) fail(`V5: ${JSON.stringify(pin?.target && { part: pin.target.part, selector: pin.target.selector })}`)
    else pass('V5 a point the page names no part for marks the element as before')
  }

  // ---------- V7: a page without the attribute is never asked ----------
  {
    const before = await q('window.__requests')
    await p.keyboard.press('p'); await sleep(200)
    const t = await q(`(() => { const r = document.getElementById('title').getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 } })()`)
    await p.mouse.move(t.x, t.y); await sleep(150)
    await p.keyboard.press('Escape')
    if (await q('window.__requests') !== before) fail('V7: hovering an element outside the parts host asked the page')
    else pass('V7 only the element that declares parts is asked')
  }
} catch (e) {
  fail(e.stack || String(e))
} finally {
  await cleanup()
}
if (failed) { console.error(`\n${failed} failure(s)`); process.exit(1) }
console.log('\nSuite V: all legs passed')
process.exit(0)
