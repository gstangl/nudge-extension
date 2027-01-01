// Suite U — Declared send. A page that renders its own choice among its own
// things (variants, records) marks them as UNITS (data-nudge-unit + id + label,
// data-nudge-unit-selected for the chosen ones) and marks a send control
// (data-nudge-send="<intent>"); Nudge only carries the choice to the agent.
// The fixture imitates the sandbox variant bar: round tabs that RE-RENDER the
// rows, a selection that spans rounds and is listed in a footer, a text field,
// one row marked as the variant on screen, presses shielded at window capture
// and clicks stopped at the bar's root, as the real bar does. Proves: a
// trusted click sends the selected units with the intent, the text and the
// page context, and reports back on the button; a script's click sends
// nothing; an empty choice sends nothing; Nudge switched off sends nothing and
// withdraws its ready mark; an element nudge on the result names the unit on
// screen; a quiet page keeps Nudge's toolbar out of sight while the send works
// and the toolbar icon only shows or hides it there; the page hears what became
// of its nudges (waiting, done) and can pull an open one back. Own bridge on
// side port 4796, page server 5197.
import { chromium } from 'playwright'
import { execFileSync, spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXT = process.env.NUDGE_EXT || path.join(HERE, '../extension')
const STORE = '/tmp/nudge-units-store'
const PORT = 4796, PAGE = 5197
fs.rmSync(STORE, { recursive: true, force: true })
const B = `http://localhost:${PORT}`
const sleep = ms => new Promise(r => setTimeout(r, ms))

const HTML = `<!doctype html><html><head><meta charset=utf8><style>
  body{margin:0;font-family:sans-serif;display:flex}
  aside{width:340px;height:100vh;background:#1a1f26;color:#eee;padding:12px;box-sizing:border-box}
  .row{display:flex;gap:10px;padding:10px;margin:8px 0;border-radius:10px}
  .row[data-nudge-unit-selected]{outline:2px solid orange}
  .row a{color:inherit;text-decoration:none}
  main{padding:60px;flex:1}
</style></head><body>
<aside id="bar">
  <div class="tabs"><button id="r2" type="button">Runde 2</button><button id="r1" type="button">1</button></div>
  <div class="list"></div>
  <footer data-nudge-scope>
    <div class="chips"></div>
    <textarea id="say" data-nudge-text></textarea>
    <button id="go" type="button" data-nudge-send="round">Weiterentwickeln</button>
    <button id="final" type="button" data-nudge-send="final" data-nudge-send-label="Final">Final ✓</button>
  </footer>
  <button id="back" type="button">Ändern</button>
</aside>
<main data-nudge-unit="sandbox-variant" data-nudge-unit-id="sbx:demo/d" data-nudge-unit-label="D · Probierblatt · Runde 2" data-nudge-unit-current><h1 id="title">Formeln mit Beispielwerten</h1></main>
<script>
  const V = { 1: [['a', 'Landkarte'], ['b', 'Rechenfluss']], 2: [['c', 'Quellenregal'], ['d', 'Probierblatt'], ['e', 'Zitieren']] }
  const label = (k) => { for (const r in V) for (const [kk, n] of V[r]) if (kk === k) return k.toUpperCase() + ' · ' + n + ' · Runde ' + r }
  const chosen = new Set()
  const unit = (k) => 'data-nudge-unit="sandbox-variant" data-nudge-unit-id="sbx:demo/' + k + '" data-nudge-unit-label="' + label(k) + '"'
  const list = document.querySelector('.list'), chips = document.querySelector('.chips')
  let round = 2
  function paint() {
    list.innerHTML = V[round].map(([k, n]) => '<div class="row" id="row-' + k + '" ' + unit(k) + (k === 'd' ? ' data-nudge-unit-current' : '') + (chosen.has(k) ? ' data-nudge-unit-selected' : '')
      + '><button type="button" class="pick" id="pick-' + k + '">☐</button><a href="?variante=' + k + '" id="name-' + k + '">' + n + '</a></div>').join('')
    chips.innerHTML = [...chosen].map(k => '<span class="chip" ' + unit(k) + ' data-nudge-unit-selected>' + k.toUpperCase() + '</span>').join('')
  }
  const bar = document.getElementById('bar')
  for (const t of ['pointerdown', 'mousedown']) addEventListener(t, (e) => { if (bar.contains(e.target)) e.stopPropagation() }, true)
  bar.addEventListener('click', (e) => {
    const t = e.target
    if (t.id === 'r1' || t.id === 'r2') { round = Number(t.id.slice(1)); paint() }
    const p = t.closest('.pick'); if (p) { const k = p.id.slice(5); chosen.has(k) ? chosen.delete(k) : chosen.add(k); paint() }
  })
  for (const t of ['click', 'pointerdown', 'mousedown']) bar.addEventListener(t, (e) => e.stopPropagation())
  window.__events = []
  bar.addEventListener('groundworks-nudge:sent', (e) => window.__events.push(JSON.parse(e.detail)), true)
  window.__status = null; window.__withdrawn = []
  document.addEventListener('groundworks-nudge:status', (e) => { window.__status = JSON.parse(e.detail) })
  document.addEventListener('groundworks-nudge:withdrawn', (e) => window.__withdrawn.push(JSON.parse(e.detail)))
  paint()
</script></body></html>`

const pageSrv = http.createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(HTML) }).listen(PAGE)
const bridge = spawn('node', [path.join(HERE, '../bridge/bridge.mjs')], { env: { ...process.env, NUDGE_STORE: STORE, NUDGE_PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'inherit'] })
async function up() { for (let i = 0; i < 30; i++) { await sleep(150); try { if ((await (await fetch(`${B}/.identity`)).json()).store === STORE) return true } catch {} } return false }
let ctx, sw
const cleanup = async () => { try { await ctx?.close() } catch {} try { bridge.kill() } catch {} try { pageSrv.close() } catch {} }
let failed = 0
const fail = (m) => { console.error('FAIL:', m); failed++ }
const pass = (m) => console.log('PASS', m)
const readPins = () => { try { return JSON.parse(fs.readFileSync(path.join(STORE, 'store.json'), 'utf8')).pins } catch { return [] } }
async function nextPin(count) {
  for (let i = 0; i < 60; i++) { const pins = readPins(); if (pins.length >= count) return pins[count - 1]; await sleep(100) }
  return null
}

try {
  if (!await up()) throw new Error('bridge did not start')
  ctx = await chromium.launchPersistentContext('', { headless: process.env.NUDGE_HEADLESS === '1', channel: 'chromium', viewport: { width: 1280, height: 800 }, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] })
  sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 })
  await sw.evaluate(p => chrome.storage.local.set({ nudgePort: p }), PORT)
  const p = await ctx.newPage()
  await p.goto(`http://localhost:${PAGE}/`, { waitUntil: 'domcontentloaded' })
  await p.locator('.pill .status').waitFor({ timeout: 15000 }); await sleep(700)

  const sr = 'document.getElementById("__groundworks-nudge-host").shadowRoot'
  const q = (expr) => p.evaluate(expr)
  const center = (id) => q(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const click = async (id) => { const c = await center(id); await p.mouse.click(c.x, c.y); await sleep(250) }
  const events = () => q('window.__events')
  const waitEvent = async (n, state) => { for (let i = 0; i < 80; i++) { const ev = await events(); if (ev.length >= n && (!state || ev.at(-1).state !== 'sending')) return ev.at(-1); await sleep(100) } return null }
  const settledEvent = async (n) => { for (let i = 0; i < 80; i++) { const ev = (await events()).filter(x => x.state !== 'sending'); if (ev.length >= n) return ev.at(-1); await sleep(100) } return null }
  const ready = () => q('document.documentElement.hasAttribute("data-nudge-send-ready")')
  const active = page => {
    const status = execFileSync(process.execPath, [path.join(HERE, '../agent/groundworks-nudge.mjs'), 'status'], {
      env: { ...process.env, NUDGE_PORT: String(PORT), NUDGE_STORE: STORE }, encoding: 'utf8', timeout: 8000,
    })
    return JSON.parse(status).tabs.find(tab => tab.url === page.url())?.active
  }
  const toggle = () => sw.evaluate(async (port) => { const [t] = await chrome.tabs.query({ url: [`http://localhost:${port}/*`] }); await chrome.tabs.sendMessage(t.id, { type: 'nudge-toggle' }) }, PAGE)

  // ---------- U1: a trusted click sends the choice across rounds ----------
  {
    if (!await ready()) fail('U1: the page must see Nudge ready while it is on')
    await click('pick-c')
    await click('r1'); await click('pick-a')
    await click('say'); await p.keyboard.type('beide verbinden')
    await click('go')
    const ev = await settledEvent(1)
    const pin = await nextPin(1)
    const state = await q(`document.getElementById('go').getAttribute('data-nudge-state')`)
    if (!pin) fail('U1: no nudge stored')
    else if (pin.units?.map(u => u.id).join() !== 'sbx:demo/c,sbx:demo/a') fail(`U1: units ${JSON.stringify(pin.units)}`)
    else if (pin.units[0].label !== 'C · Quellenregal · Runde 2') fail(`U1: unit label ${pin.units[0].label}`)
    else if (pin.intent?.id !== 'round' || pin.intent?.label !== 'Weiterentwickeln') fail(`U1: intent ${JSON.stringify(pin.intent)}`)
    else if (pin.text !== 'beide verbinden') fail(`U1: text "${pin.text}"`)
    else if (pin.context?.map(u => u.id).join() !== 'sbx:demo/d') fail(`U1: context ${JSON.stringify(pin.context)}`)
    else if (!ev || ev.id !== pin.id || !['sent', 'queued'].includes(ev.state) || ev.state !== state) fail(`U1: page report ${JSON.stringify(ev)} / ${state}`)
    else pass('U1 a trusted click sends the units chosen across rounds, the intent, the text and the unit on screen, and reports back')
    const md = fs.readdirSync(path.join(STORE, 'inbox')).map(f => fs.readFileSync(path.join(STORE, 'inbox', f), 'utf8')).join('\n')
    if (!md.includes('`round` — Weiterentwickeln') || !md.includes('`sbx:demo/a` — A · Landkarte · Runde 1')) fail('U1: inbox mirror must name intent and units')
  }

  // ---------- U2: the label attribute names the intent; a page script's click sends nothing ----------
  {
    await click('final')
    await settledEvent(2)
    const pin = await nextPin(2)
    if (pin?.intent?.id !== 'final' || pin.intent.label !== 'Final') fail(`U2: intent ${JSON.stringify(pin?.intent)}`)
    await q(`document.getElementById('go').click()`); await sleep(1200)
    if (readPins().length !== 2) fail(`U2: a scripted click must not send, store has ${readPins().length}`)
    else pass('U2 data-nudge-send-label names the intent; a scripted click sends nothing')
  }

  // ---------- U3: an empty choice sends nothing ----------
  {
    await click('r2'); await click('pick-c'); await click('r1'); await click('pick-a')
    const before = (await events()).length
    await click('go'); await sleep(600)
    const ev = (await events()).slice(before).at(-1)
    if (readPins().length !== 2) fail('U3: nothing selected must send nothing')
    else if (ev?.state !== 'failed' || ev.reason !== 'nothing_selected') fail(`U3: report ${JSON.stringify(ev)}`)
    else pass('U3 an empty choice sends nothing and says why')
  }

  // ---------- U4: off means off for the declared send too ----------
  {
    await click('pick-b')
    await toggle(); await sleep(500)
    const off = await ready()
    const reportedOff = active(p)
    await click('go'); await sleep(900)
    const n = readPins().length
    await toggle(); await sleep(500)
    if (off) fail('U4: the ready mark must go while Nudge is off')
    else if (reportedOff !== false || active(p) !== true) fail('U4: status must follow both toggles without a reload')
    else if (n !== 2) fail('U4: a click while off must not send')
    else if (!await ready()) fail('U4: the ready mark must return when Nudge is on again')
    else pass('U4 switched off, Nudge neither sends nor claims to be ready')
  }

  // ---------- U5: an element nudge on the result names the unit on screen ----------
  {
    await p.keyboard.press('p'); await sleep(200)
    await click('title')
    await p.keyboard.type('tighter heading')
    await p.keyboard.press('Enter')
    const pin = await nextPin(3)
    if (pin?.units !== null || pin?.intent !== null) fail(`U5: an element nudge has no units/intent: ${JSON.stringify(pin && { units: pin.units, intent: pin.intent })}`)
    else if (pin?.context?.map(u => u.id).join() !== 'sbx:demo/d') fail(`U5: context ${JSON.stringify(pin?.context)}`)
    else pass('U5 an element nudge on the result carries the unit on screen as context')
  }

  // ---------- U6: the page hears what became of its nudges ----------
  {
    await p.evaluate(() => document.dispatchEvent(new CustomEvent('groundworks-nudge:status-request'))); await sleep(300)
    const st = await q('window.__status')
    const mine = st?.nudges?.map(n => `${n.id}:${n.state}:${n.intent?.id}`).join()
    if (!st?.ready || st.agent !== null) fail(`U6: status header ${JSON.stringify(st && { ready: st.ready, agent: st.agent })}`)
    else if (mine !== 'nudge_1:waiting:round,nudge_2:waiting:final') fail(`U6: page nudges ${mine}`)
    else {
      await fetch(`${B}/comments/nudge_1/resolve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      let done = ''
      for (let i = 0; i < 40 && !done.includes('nudge_1:done'); i++) { await sleep(100); done = ((await q('window.__status'))?.nudges || []).map(n => `${n.id}:${n.state}`).join() }
      if (!done.includes('nudge_1:done')) fail(`U6: a resolve must reach the page, got ${done}`)
      else pass('U6 the page hears its own nudges (no element nudges) and their state, waiting then done')
    }
  }

  // ---------- U6b: reading a nudge with `show` tells the page it was picked up ----------
  // (2026-12-13) The state words stay; the additive `pickedUpAt` carries the read.
  {
    const before = ((await q('window.__status'))?.nudges || []).find(n => n.id === 'nudge_2')
    const cli = spawn(process.execPath, [path.join(HERE, '../agent/groundworks-nudge.mjs'), 'show', 'nudge_2'], { env: { ...process.env, NUDGE_PORT: String(PORT), NUDGE_AGENT_ID: 'u6b-reader' }, stdio: 'ignore' })
    const code = await new Promise(done => cli.on('exit', done))
    let after = null
    for (let i = 0; i < 40 && !after?.pickedUpAt; i++) { await sleep(100); after = ((await q('window.__status'))?.nudges || []).find(n => n.id === 'nudge_2') }
    const late = await fetch(`${B}/comments/nudge_1/picked-up`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"session":"u6b-reader"}' })
    if (before?.pickedUpAt !== null) fail(`U6b: an unread nudge reports pickedUpAt null, got ${JSON.stringify(before)}`)
    else if (code !== 0 || !Date.parse(after?.pickedUpAt || '')) fail(`U6b: show must mark the pickup (exit ${code}), got ${JSON.stringify(after)}`)
    else if (after.state !== before.state) fail(`U6b: pickup must not change the state word, ${before.state} -> ${after.state}`)
    else if (late.status !== 409) fail(`U6b: a resolved nudge cannot be picked up, got ${late.status}`)
    else pass('U6b show marks the pickup; the page hears pickedUpAt with its state unchanged; a done nudge refuses')
  }

  // ---------- U7: a trusted click pulls an open nudge back; a scripted one does not ----------
  {
    await q(`document.getElementById('back').setAttribute('data-nudge-withdraw', 'nudge_2')`)
    await q(`document.getElementById('back').click()`); await sleep(700)
    const still = readPins().some(x => x.id === 'nudge_2')
    await click('back'); await sleep(900)
    const w = await q('window.__withdrawn')
    const gone = !readPins().some(x => x.id === 'nudge_2')
    await q(`document.getElementById('back').setAttribute('data-nudge-withdraw', 'nudge_1')`)
    await click('back'); await sleep(700)
    const w2 = (await q('window.__withdrawn')).at(-1)
    if (!still) fail('U7: a scripted click must not withdraw')
    else if (!gone || !w.some(x => x.id === 'nudge_2' && x.ok)) fail(`U7: withdrawal ${JSON.stringify(w)} gone=${gone}`)
    else if (w2?.ok !== false || w2.reason !== 'not_open') fail(`U7: a done nudge cannot be pulled back, got ${JSON.stringify(w2)}`)
    else pass('U7 a trusted click withdraws an open nudge and reports it; a scripted click and a done nudge do not')
  }

  // ---------- U8: a quiet page hides Nudge's toolbar; the icon shows it without switching off ----------
  {
    const pillShown = () => q(`getComputedStyle(${sr}.querySelector('.pill')).display !== 'none'`)
    await q(`document.documentElement.setAttribute('data-nudge-chrome', 'quiet')`); await sleep(300)
    const hidden = !await pillShown() && await ready()
    await toggle(); await sleep(400)
    const shown = await pillShown() && await ready()
    await toggle(); await sleep(400)
    const again = !await pillShown() && await ready()
    await click('go') // B is still chosen from U4
    const ev = await settledEvent(3)
    const feed = await q(`${sr}.querySelector('.feed')?.textContent || ''`)
    await p.keyboard.press('p'); await sleep(300)
    const byKey = await pillShown()
    await p.keyboard.press('Escape')
    await q(`document.documentElement.removeAttribute('data-nudge-chrome'); sessionStorage.removeItem('groundworks-nudge-shown')`)
    if (!hidden) fail('U8: a quiet page must hide the toolbar while Nudge stays ready')
    else if (!shown) fail('U8: the icon must show the toolbar on a quiet page, not switch Nudge off')
    else if (!again) fail('U8: the icon again must hide it, Nudge still on')
    else if (!ev || !['sent', 'queued'].includes(ev.state)) fail(`U8: the send must work on a quiet page, got ${JSON.stringify(ev)}`)
    else if (feed.includes(ev.id)) fail(`U8: a quiet page gets no Nudge toast, feed "${feed}"`)
    else if (!byKey) fail('U8: P must bring the toolbar up with its tool')
    else pass('U8 a quiet page keeps the toolbar and toasts out of sight, sends all the same, and the icon or P show it')
  }

  // ---------- U9: a choice needs no tab registration; the tab still registers later ----------
  {
    // A busy machine: the worker's probe of the document gets no answer.
    await sw.evaluate(() => {
      const real = chrome.tabs.sendMessage.bind(chrome.tabs)
      globalThis.__stall = true
      chrome.tabs.sendMessage = (id, msg, ...rest) => globalThis.__stall && msg?.type === 'nudge-document-current' ? new Promise(() => {}) : real(id, msg, ...rest)
    })
    const before = readPins().length
    const p9 = await ctx.newPage()
    await p9.goto(`http://localhost:${PAGE}/?u9`, { waitUntil: 'domcontentloaded' })
    const tabOf = async () => (await (await fetch(`${B}/.identity`)).json()).tabs?.find(t => t.url.includes('?u9'))
    let tab = null
    for (let i = 0; i < 100 && !tab; i++) { await sleep(100); tab = await tabOf() }
    const unregistered = tab && !tab.browserSource
    await p9.evaluate(() => document.dispatchEvent(new CustomEvent('groundworks-nudge:status-request')))
    const told = await p9.evaluate(() => window.__status?.source)
    await p9.click('#pick-d')
    await p9.click('#go')
    let ev = null
    for (let i = 0; i < 20 && !['sent', 'queued', 'failed'].includes(ev?.state); i++) { await sleep(100); ev = await p9.evaluate(() => window.__events.at(-1)) }
    const pins = readPins()
    await sw.evaluate(() => { globalThis.__stall = false })
    for (let i = 0; i < 200 && !tab?.browserSource; i++) { await sleep(100); tab = await tabOf() }
    if (!unregistered) fail('U9: the stall must leave the tab unregistered')
    else if (!['sent', 'queued'].includes(ev?.state)) fail(`U9: the send must go out within 2 s, got ${JSON.stringify(ev)}`)
    else if (pins.length !== before + 1 || pins.at(-1).units?.[0]?.id !== 'sbx:demo/d') fail(`U9: exactly this choice must be stored, got ${pins.length - before}`)
    else if (told !== 'ready') fail(`U9: the page must not be told to wait, got ${told}`)
    else if (!tab?.browserSource) fail('U9: the bridge must learn the late registration')
    else pass('U9 a choice arrives at once from a tab that could not register, and the tab registers later')
  }
  // U10: a pull order stays with its original session after a switch to push.
  {
    const host = `localhost:${PAGE}`
    const thread = { state: 'running', href: 'https://app.t3.codes/threads/123e4567-e89b-12d3-a456-426614174000/123e4567-e89b-12d3-a456-426614174001' }
    const pull = { label: 'Codex sandbox', runtime: 'Codex', hosts: [host], thread, session: 'units_pull', pid: 101, since: 1, wake: 'pull' }
    const push = { label: 'Claude sandbox', session: 'units_push', pid: 102, since: 2, wake: 'push' }
    const post = (route, body) => fetch(`${B}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const select = session => post('/agent/owner', { host, session })
    const p10 = await ctx.newPage()
    await p10.goto(`http://${host}/?u10`, { waitUntil: 'domcontentloaded' })
    const offline = await (await post('/comments', {
      url: p10.url(), text: 'offline choice', units: [{ kind: 'sandbox-variant', id: 'sbx:offline/a', label: 'A' }], intent: { id: 'round', label: 'Develop' },
    })).json()
    if (!offline.id || readPins().find(n => n.id === offline.id)?.owner) throw new Error('U10 expected an unassigned offline order')
    await post('/agent/heartbeat', pull)
    await select(pull.session)
    await post(`/comments/${offline.id}/picked-up`, { session: pull.session })
    await p10.waitForFunction(() => window.__status?.agent === 'Codex sandbox')
    const before = await p10.evaluate(() => window.__status)
    if (before.thread?.href !== thread.href || before.runtime !== 'Codex') fail('U10 missing scoped thread details')
    if (before.wake !== 'pull') fail(`U10: pull recipient was advertised as ${JSON.stringify(before.wake)}`)
    const count = readPins().length
    await p10.click('#pick-d')
    await p10.click('#go')
    const pin = await nextPin(count + 1)
    if (pin?.owner?.session !== pull.session) throw new Error('U10: the bridge did not bind the order to the pull session')
    await post('/agent/heartbeat', push)
    await select(push.session)
    await p10.waitForFunction(() => window.__status?.agent === 'Claude sandbox')
    const after = await p10.evaluate(() => window.__status)
    const order = after.nudges.find(n => n.id === pin.id)
    if (after.wake !== 'push' || order?.state !== 'received' || order?.agent !== pull.label) fail(`U10: switching future sends relabelled the existing order: ${JSON.stringify(order)}`)
    else pass('U10 the page sees the wake mode of the next recipient and retains the original pull order')
    if (after.thread || order?.thread?.href !== thread.href) fail('U10 thread must follow the order owner')
    await post('/agent/heartbeat', { ...pull, thread: { ...thread, state: 'input' } })
    await p10.waitForFunction(id => window.__status.nudges.find(n => n.id === id)?.thread?.state === 'input', pin.id)
    await post(`/comments/${offline.id}/resolve`, {})
    await p10.waitForFunction(id => window.__status.nudges.find(n => n.id === id)?.state === 'done', offline.id)
    const resolved = await p10.evaluate(id => window.__status.nudges.find(n => n.id === id), offline.id)
    if (!resolved.pickedUpAt || resolved.agent !== pull.label || resolved.thread?.href !== thread.href) fail('U10 the first reader must survive a host switch and resolution')
    else pass('U10 offline orders retain the original reader when the next recipient changes')
    const replacement = { ...thread, href: thread.href.slice(0, -1) + '2' }
    await post('/agent/heartbeat', { ...pull, thread: replacement, label: 'New thread', wake: 'push', pid: 103, since: 3 })
    await select(pull.session)
    await p10.waitForFunction(href => window.__status.thread?.href === href, replacement.href)
    const switched = await p10.evaluate(() => window.__status)
    if (switched.nudges.some(n => [offline.id, pin.id].includes(n.id) && n.thread)) fail('U10 reusing an agent id must not change earlier orders to a different thread')
    const old = switched.nudges.find(n => n.id === pin.id)
    if (old?.state !== 'waiting' || old.agent !== pull.label) fail('U10 reused session must not lend its wake mode')
    const foreign = await post(`/comments/${pin.id}/picked-up`, { session: pull.session })
    if (foreign.status !== 409) fail('U10 a replacement thread cannot acknowledge the original order')
    const show = async t => {
      const cli = spawn(process.execPath, [path.join(HERE, '../agent/groundworks-nudge.mjs'), 'show', pin.id, '--agent-id', pull.session], {
        env: { ...process.env, NUDGE_PORT: String(PORT), NUDGE_STORE: STORE, T3CODE_THREAD_ID: t.href.split('/').at(-1) }, stdio: 'ignore',
      })
      if (await new Promise(done => cli.on('exit', done)) !== 0) fail('U10 show failed')
    }
    await show(replacement)
    if (readPins().find(n => n.id === pin.id)?.pickedUpAt) fail('U10 the wrong CLI reader must leave the order unread')
    pull.since = 4
    await post('/agent/heartbeat', pull)
    await show(thread)
    if (!readPins().find(n => n.id === pin.id)?.pickedUpAt) fail('U10 the original reader must still be able to acknowledge its order')
    else pass('U10 reused agent IDs cannot inherit activity, wake mode or acknowledgement')
    await p10.waitForFunction(id => !!window.__status.nudges.find(n => n.id === id)?.thread, pin.id)
    await post('/agent/heartbeat', { ...pull, hosts: ['other.localhost:3010'] })
    await p10.waitForFunction(id => window.__status.nudges.find(n => n.id === id)?.thread === null, pin.id)
    pass('U10 activity changes reach only the owning preview and disappear on lost host claim')
  }
  // ---------- U11: switched off elsewhere, a quiet page keeps its own send ----------
  // Off is global. Clicking the icon in one tab, only to clear its toolbar away, used to cut the declared
  // send of every quiet page, and nothing on such a page said how to switch it back on.
  {
    const p11 = await ctx.newPage()
    await p11.goto(`http://localhost:${PAGE}/?u11`, { waitUntil: 'domcontentloaded' }); await sleep(700)
    const state = () => p11.evaluate(() => ({
      ready: document.documentElement.hasAttribute('data-nudge-send-ready'),
      pill: getComputedStyle(document.getElementById('__groundworks-nudge-host').shadowRoot.querySelector('.pill')).display !== 'none',
    }))
    const quiet = on => p11.evaluate(v => document.documentElement.toggleAttribute('data-nudge-chrome', v) && document.documentElement.setAttribute('data-nudge-chrome', 'quiet'), on)
    const off = v => sw.evaluate(x => chrome.storage.local.set({ nudgeOff: x }), v)
    await quiet(true); await sleep(200)
    await off(true); await sleep(400)
    const live = await state()
    await p11.reload({ waitUntil: 'domcontentloaded' }); await sleep(500)
    const plain = await state() // the page has not declared itself quiet yet: off holds
    const plainActive = active(p11)
    await quiet(true); await sleep(400)
    const late = await state()
    const quietActive = active(p11)
    await p11.keyboard.press('p'); await sleep(200)
    const key = await state()
    const count = readPins().length
    await p11.click('#pick-d'); await p11.click('#go')
    const pin = await nextPin(count + 1)
    await quiet(false); await sleep(300)
    const left = await state()
    const leftActive = active(p11)
    await off(false); await sleep(300)
    if (!live.ready || live.pill) fail(`U11: switching off elsewhere must leave the quiet page ready and bare, got ${JSON.stringify(live)}`)
    else if (plainActive !== false || quietActive !== true || leftActive !== false || active(p11) !== true)
      fail('U11: status must follow the effective state on reload, entering and leaving quiet mode, and re-enabling')
    else if (plain.ready || plain.pill) fail(`U11: off must hold until the page declares itself quiet, got ${JSON.stringify(plain)}`)
    else if (!late.ready || late.pill) fail(`U11: a page that turns quiet while off must become ready, got ${JSON.stringify(late)}`)
    else if (key.pill) fail('U11: while off, P must not bring the tools up')
    else if (!pin) fail('U11: the declared send must arrive while Nudge is off elsewhere')
    else if (left.ready || left.pill) fail(`U11: without quiet, off must hold again, got ${JSON.stringify(left)}`)
    else pass('U11 switched off elsewhere, a quiet page keeps its declared send and shows none of Nudge\'s tools')
  }
} catch (e) {
  fail(e.stack || String(e))
} finally {
  await cleanup()
}
if (failed) { console.error(`\n${failed} failure(s)`); process.exit(1) }
console.log('\nSuite U: all legs passed')
process.exit(0)
