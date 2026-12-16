// Suite AB — An idle Codex session wakes from a browser choice (live, manual).
// Real chain: a trusted click on a declared send -> extension -> bridge ->
// watcher -> `codex queue` -> the same idle ACP session starts a turn, reads the
// Nudge and resolves it, without another chat message. The session itself starts
// the watcher, so its identity and the watcher's survival are part of the proof.
//
//   node test/codex-live-wake.mjs <codex-acp entry file (dist/index.js)>
//
// Uses the signed-in Codex account for two short turns in full-access mode (the
// watcher needs the loopback bridge), in an empty temporary directory. Own
// bridge on side port 4824, page server 5324, throwaway store. Deletes only the
// session it created.
import { chromium } from 'playwright'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const adapter = process.argv[2]
if (!adapter || !fs.existsSync(adapter)) { console.error('Usage: node test/codex-live-wake.mjs <codex-acp dist/index.js>'); process.exit(2) }
const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXT = process.env.NUDGE_EXT || path.join(HERE, '../extension')
const CLI = path.join(HERE, '../agent/groundworks-nudge.mjs')
const PORT = 4824, PAGE = 5324
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-codex-live-')))
const STORE = path.join(work, 'store'), cwd = path.join(work, 'project')
fs.mkdirSync(cwd)
const env = { ...process.env, NUDGE_STORE: STORE, NUDGE_PORT: String(PORT) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until(check, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await check(); if (v) return v; await sleep(250) } return null }
let failed = 0
const fail = m => { console.error('FAIL:', m); failed++ }
const pass = m => console.log('PASS', m)

const page = `<!doctype html><meta charset=utf8><div data-nudge-scope>
  <span data-nudge-unit="sandbox-variant" data-nudge-unit-id="sbx:live/a" data-nudge-unit-label="A" data-nudge-unit-selected>A</span>
  <textarea data-nudge-text>Delivery test. Change no files. Resolve this Nudge, then reply with exactly: WOKEN</textarea>
  <button id="go" data-nudge-send="round">Develop further</button></div>
<script>window.__events=[];document.addEventListener('groundworks-nudge:sent',e=>window.__events.push(JSON.parse(e.detail)),true)</script>`
const pages = http.createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(page) }).listen(PAGE)
const bridge = spawn('node', [path.join(HERE, '../bridge/bridge.mjs')], { env: { ...env, NUDGE_NO_RELOAD: '1' }, stdio: ['ignore', 'ignore', 'inherit'] })
const agent = spawn(process.execPath, [adapter], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })

const waiting = new Map()
let nextId = 1, said = ''
const write = message => agent.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); write({ id, method, params }) })
createInterface({ input: agent.stdout }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id !== undefined && !m.method) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w?.reject(new Error(JSON.stringify(m.error))) : w?.resolve(m.result); return }
  if (m.id !== undefined) { write({ id: m.id, error: { code: -32601, message: 'not available in this test' } }); return }
  if (process.env.NUDGE_TEST_TRACE && /^tool_call/.test(m.params?.update?.sessionUpdate)) console.error(JSON.stringify(m.params.update).slice(0, 900))
  if (m.params?.update?.sessionUpdate === 'agent_message_chunk') said += m.params.update.content?.text ?? ''
})
const identity = async () => { try { return await (await fetch(`http://localhost:${PORT}/.identity?host=localhost:${PAGE}`)).json() } catch { return null } }
const pin = () => { try { return JSON.parse(fs.readFileSync(path.join(STORE, 'store.json'), 'utf8')).pins[0] } catch { return null } }

let ctx, sessionId
try {
  if (!await until(async () => (await identity())?.store === STORE, 6000)) throw new Error('bridge did not start')
  await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'nudge-test', version: '0' } })
  ;({ sessionId } = await request('session/new', { cwd, mcpServers: [] }))
  await request('session/set_config_option', { sessionId, configId: 'mode', value: 'agent-full-access' })
  await request('session/prompt', { sessionId, prompt: [{ type: 'text', text:
    `Start this command as a long-running process, leave it running in the background, and do not poll it again: node ${CLI} watch --label "Codex live" --url http://localhost:${PAGE}/\nThen reply with exactly: READY` }] })
  const armed = await until(async () => (await identity())?.agents?.find(a => a.label === 'Codex live'), 10_000)
  if (armed?.session !== sessionId || armed.runtime !== 'Codex' || armed.wake !== 'push') throw new Error(`AB1: ${JSON.stringify(armed)}, said ${JSON.stringify(said.slice(-200))}`)
  pass('AB1 the Codex session arms as push without being told to')

  await sleep(15_000) // really idle: its turn is over, nobody writes
  if (!(await identity())?.agents?.some(a => a.session === sessionId)) throw new Error('AB1: the watcher did not outlive the turn')
  said = ''
  ctx = await chromium.launchPersistentContext('', { headless: true, channel: 'chromium', args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] })
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 })
  await sw.evaluate(p => chrome.storage.local.set({ nudgePort: p }), PORT)
  const tab = await ctx.newPage()
  await tab.goto(`http://localhost:${PAGE}/`)
  await tab.locator('html[data-nudge-send-ready]').waitFor({ state: 'attached' })
  await sleep(1000)
  const clicked = Date.now()
  const after = () => `${((Date.now() - clicked) / 1000).toFixed(1)} s`
  await tab.click('#go')
  const sent = await until(() => tab.evaluate(() => window.__events.find(e => e.state !== 'sending')), 15_000)
  if (sent?.state !== 'sent' || sent.wake !== 'push') fail(`AB2: the page must hear of a push delivery, got ${JSON.stringify(sent)}`)
  else pass(`AB2 the page hears that its choice reached a session that wakes (${after()})`)
  if (!await until(() => pin()?.status === 'resolved', 120_000)) fail(`AB3: the idle session did not act, said ${JSON.stringify(said.slice(-120))}`)
  else pass(`AB3 the idle session read and resolved it by itself (${after()})`)
  if (!await until(() => /WOKEN/.test(said), 60_000)) fail(`AB4: no answer in the conversation, said ${JSON.stringify(said.slice(-120))}`)
  else pass(`AB4 its answer reached the same conversation (${after()})`)
} catch (error) { fail(error.message) } finally {
  try { await ctx?.close() } catch { /* closed */ }
  agent.kill(); bridge.kill(); pages.close()
  await sleep(1500)
  if (sessionId) {
    const gone = spawnSync('codex', ['delete', '--force', sessionId], { encoding: 'utf8', timeout: 60_000 })
    if (gone.status) console.error('Test session left behind:', sessionId, gone.stderr.trim())
  }
  fs.rmSync(work, { recursive: true, force: true })
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS')
process.exit(failed ? 1 : 0)
