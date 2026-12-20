#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveAgentId,
  resolveAgentRuntime,
  resolveAgentSurface,
  resolveStoreDir,
  resolveWake,
} from './runtime.mjs'
import { ensureBridge } from '../bridge/lifecycle.mjs'
import { discoverPreviews, previewHost } from './preview-hosts.mjs'
import { matchesThread, threadKey } from './t3-status.mjs'
import { canQueue, codexThread } from './codex-wake.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const PORT = Number(process.env.NUDGE_PORT || 4700)
const BASE = `http://127.0.0.1:${PORT}`
const acpLaunched = Boolean(process.env.NUDGE_ACP_DIR && process.env.NUDGE_ACP_TOKEN)
const acpBridge = async action => (await import('./acp-wake.mjs')).acpBridge(action)

function parseArgs(args) {
  const options = {}
  const positionals = []
  for (let i = 0; i < args.length; i++) {
    const value = args[i]
    if (!value.startsWith('--')) { positionals.push(value); continue }
    const [raw, inline] = value.slice(2).split(/=(.*)/s)
    if (inline !== undefined) options[raw] = inline
    else if (args[i + 1] && !args[i + 1].startsWith('--')) options[raw] = args[++i]
    else options[raw] = true
  }
  return { options, positionals }
}

const die = (message, code = 1) => { console.error(message); process.exit(code) }
const print = (value) => console.log(JSON.stringify(value, null, 2))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function request(route, init = {}) {
  const response = await fetch(`${BASE}${route}`, { signal: AbortSignal.timeout(2000), ...init })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`${response.status} ${body.error || response.statusText}`)
  return body
}

async function identity(required = true) {
  try { return acpLaunched ? await acpBridge('status') : await request('/.identity') }
  catch (error) {
    if (required) die(`Nudge bridge unavailable on ${BASE}: ${error.message}`, 2)
    return null
  }
}

async function storeDir() {
  const live = await identity(false)
  return live?.store || resolveStoreDir()
}

async function readState() {
  const dir = await storeDir()
  let store = { seq: 0, pins: [] }
  let selection = null
  try { store = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8')) } catch { /* fresh store */ }
  try { selection = JSON.parse(fs.readFileSync(path.join(dir, 'selection.json'), 'utf8')) } catch { /* no selection */ }
  return { dir, store, selection, withdrawn: readWithdrawn(dir) }
}

function readWithdrawn(dir) {
  const out = []
  let files = []
  try { files = fs.readdirSync(path.join(dir, 'inbox')) } catch { return out }
  for (const file of files) {
    const id = file.match(/^((?:pin|nudge)_\d+)\.withdrawn\.md$/)?.[1]
    if (!id) continue
    let text = ''
    try { text = fs.readFileSync(path.join(dir, 'inbox', file), 'utf8') } catch { continue }
    const at = text.match(/^- withdrawn: (.+)$/m)?.[1] || null
    out.push({
      id,
      label: Number(text.match(/^# \S+ \(#(\d+)\)/m)?.[1] || labelOf(id)),
      withdrawnAt: at,
      owner: {
        label: text.match(/^- agent: (.+)$/m)?.[1] || null,
        session: text.match(/^- session: (.+)$/m)?.[1] || null,
      },
      url: text.match(/^- url: (.+)$/m)?.[1] || null,
      file: path.join(dir, 'inbox', file),
    })
  }
  return out
}

const labelOf = (id) => {
  const n = Number(String(id).replace(/^(?:pin|nudge)_/, ''))
  return Number.isFinite(n) && n > 0 ? ((n - 1) % 999) + 1 : 0
}

function resolveReference(pins, reference) {
  const raw = String(reference || '').trim()
  const exact = pins.find((pin) => pin.id === raw)
  if (exact) return exact
  const number = Number(raw.replace(/^(?:#|pin_|nudge_)/, ''))
  if (!Number.isFinite(number)) return null
  return pins.findLast((pin) => pin.status === 'open' && labelOf(pin.id) === number)
    || pins.find((pin) => pin.id === `nudge_${number}` || pin.id === `pin_${number}`)
    || pins.findLast((pin) => labelOf(pin.id) === number)
    || null
}

function pinRecord(pin, dir) {
  return {
    id: pin.id,
    label: labelOf(pin.id),
    status: pin.status,
    createdAt: pin.createdAt,
    owner: pin.owner || null,
    prompt: pin.text || null,
    markOnly: !pin.text && !pin.intent,
    url: pin.url,
    target: pin.target || null,
    targets: pin.targets || null,
    units: pin.units || null,
    intent: pin.intent || null,
    context: pin.context || null,
    amendments: pin.amendments || [],
    files: {
      inbox: path.join(dir, 'inbox', `${pin.id}.md`),
      before: pin.screenshot ? path.join(dir, pin.screenshot) : null,
      after: pin.screenshotAfter ? path.join(dir, pin.screenshotAfter) : null,
    },
  }
}

const hostOf = (url) => {
  try { return new URL(url).host.replace(/^127\.0\.0\.1(?=:|$)/, 'localhost') } catch { return '' }
}

function ownsOwnerless(url, agentId, live) {
  const host = hostOf(url)
  const route = live?.routes?.find((item) => item.host === host)
  if (route) return route.owner?.session === agentId
  const agents = live?.agents || []
  const key = new Map(live?.owners || []).get(host) || new Map(live?.owners || []).get('*')
  const picked = key && agents.find(agent => (agent.session ? `s:${agent.session}` : `p:${agent.pid}`) === key)
  if (picked) return picked.session === agentId
  const claimed = agents.filter(agent => agent.hosts?.includes(host))
  const eligible = claimed.length ? claimed : agents.filter(agent => agent.hosts == null)
  return eligible.reduce((latest, agent) => !latest || agent.since >= latest.since ? agent : latest, null)?.session === agentId
}

function matchesPort(value, port) {
  const expected = String(port).replace(/^:/, '')
  if (!/^\d+$/.test(expected) || Number(expected) < 1 || Number(expected) > 65535) return false
  try {
    const url = new URL(value)
    const actual = url.port || (url.protocol === 'http:' ? '80' : url.protocol === 'https:' ? '443' : '')
    return actual !== '' && Number(actual) === Number(expected)
  } catch { return false }
}

const myThread = threadKey(process.env.T3CODE_THREAD_ID)
function scopedPins(pins, { agentId, port, host, all, live }) {
  return pins.filter((pin) => {
    if (port && !matchesPort(pin.url, port)) return false
    if (host && hostOf(pin.url) !== host) return false
    if (all || !agentId) return true
    return (pin.owner?.session === agentId && matchesThread(pin, myThread)) || (!pin.owner?.session && ownsOwnerless(pin.url, agentId, live))
  })
}

function scopedWithdrawn(items, { agentId, port, host, all, live }) {
  return items.filter((item) => {
    if (item.withdrawnAt && Date.now() - Date.parse(item.withdrawnAt) > 30 * 60_000) return false
    if (port && !matchesPort(item.url, port)) return false
    if (host && hostOf(item.url) !== host) return false
    if (all || !agentId) return true
    return item.owner?.session === agentId || (!item.owner?.session && ownsOwnerless(item.url, agentId, live))
  })
}

function usage() {
  console.log(`groundworks-nudge <command>

  watch --label <name> [--project <directory> | --url <preview-url>] [--agent-id <id>] [--runtime <name>] [--surface <name>] [--wake push|pull]
  previews [--project <directory>]
  status [--check [--browser chrome|safari] [--url <preview-url>] [--port <app-port>] [--runtime <name>] [--agent-id <id>]]
  context [--agent-id <id>] [--url <preview-url>] [--port <port>] [--all]
  list [--agent-id <id>] [--url <preview-url>] [--port <port>] [--all]
  show <#label|nudge_id>
  selection
  resolve <#label|nudge_id> [--wait-evidence <ms>]
  bridge
  ensure-bridge
  acp <claude-code|codex> -- <agent command> [args...]
  acp-arm --label <name> --project <worktree>
  store-path
  --version`)
}

const [command = 'help', ...rawArgs] = process.argv.slice(2)
const { options, positionals } = parseArgs(rawArgs)

// Pickup (bridge 0.24.0): reading an open nudge's full context tells the bridge
// this session has it, so the page can say "picked up" instead of a bare
// "working". Best effort and bounded: reading never fails because of it, and an
// older bridge without the route simply answers 404.
async function markPickedUp(pins, agentId) {
  await Promise.all(pins.filter(pin => pin.status === 'open' && matchesThread(pin, myThread)).map(pin => request(`/comments/${pin.id}/picked-up`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: agentId || '', ...(pin.ownerThreadKey ? { threadKey: myThread } : {}) }),
  }).catch(() => null)))
}

if (command === 'help' || command === '--help' || command === '-h') {
  usage()
} else if (command === '--version') {
  console.log(JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8')).version_name)
} else if (command === 'bridge') {
  await import(path.join(ROOT, 'bridge', 'bridge.mjs'))
} else if (command === 'ensure-bridge') {
  if (acpLaunched) print(await acpBridge('ensure'))
  else {
    const result = await ensureBridge({ port: PORT, store: resolveStoreDir(), bridge: path.join(ROOT, 'bridge', 'bridge.mjs') })
    print({ state: result.state, bridge: result.identity })
  }
} else if (command === 'acp') {
  const [runtime, separator, executable, ...args] = rawArgs
  if (separator !== '--') die('Separate the ACP agent command using --', 2)
  const { proxyAcp } = await import('./acp-wake.mjs')
  try { await proxyAcp(runtime, executable, args) }
  catch (error) { die(error.message, 2) }
} else if (command === 'acp-arm') {
  if (typeof options.label !== 'string' || typeof options.project !== 'string') die('acp-arm requires --label and --project', 2)
  const { armAcp } = await import('./acp-wake.mjs')
  try { print(await armAcp(options)) }
  catch (error) { die(error.message, 2) }
} else if (command === 'watch') {
  const label = String(options.label || positionals.join(' ')).trim()
  if (!label) die('watch requires --label <name>')
  if (options.url !== undefined) {
    try { previewHost(String(options.url)) } catch (error) { die(error.message, 2) }
    process.env.NUDGE_PREVIEW_URL = String(options.url)
  }
  if (options.project !== undefined) process.env.NUDGE_PROJECT = fs.realpathSync(String(options.project))
  const agentId = String(options['agent-id'] || resolveAgentId() || `agent-${crypto.randomUUID().slice(0, 12)}`).slice(0, 128)
  process.env.NUDGE_AGENT_ID = agentId
  process.env.NUDGE_AGENT_LABEL = label
  process.env.NUDGE_AGENT_RUNTIME = String(options.runtime || resolveAgentRuntime())
  process.env.NUDGE_AGENT_SURFACE = String(options.surface || resolveAgentSurface())
  process.env.NUDGE_WAKE = String(options.wake || resolveWake())
  // A Codex session is woken through its own queue, never through this output.
  // So push is checked here rather than taken from the caller; an explicit pull
  // stays pull, and the ACP launcher brings its own wake.
  const thread = process.env.NUDGE_WATCH_JSON === '1' ? null : codexThread()
  if (thread && options.wake !== 'pull') {
    process.env.NUDGE_WAKE = await canQueue() ? 'push' : 'pull'
    if (process.env.NUDGE_WAKE === 'push') process.env.NUDGE_CODEX_THREAD = thread
  }
  const arming = {
    state: 'arming',
    agentId,
    label,
    runtime: process.env.NUDGE_AGENT_RUNTIME,
    surface: process.env.NUDGE_AGENT_SURFACE,
    wake: process.env.NUDGE_WAKE === 'push' ? 'push' : 'pull',
  }
  if (process.env.NUDGE_WATCH_JSON === '1') console.log(JSON.stringify(arming))
  else print(arming)
  await import(path.join(ROOT, 'bridge', 'watch-nudges.mjs'))
} else if (command === 'previews') {
  print(discoverPreviews({ cwd: options.project === undefined ? process.cwd() : String(options.project) }))
} else if (command === 'status' && options.check !== undefined) {
  const { checkStatus } = await import('./status-check.mjs')
  try {
    if (options.check !== true) throw new Error('status --check is a flag and takes no value')
    print(await checkStatus({
      browser: options.browser ?? null,
      appPort: options.port === undefined ? null : Number(options.port),
      appUrl: options.url === undefined ? null : String(options.url),
      runtime: options.runtime === undefined ? resolveAgentRuntime() : String(options.runtime),
      agentId: options['agent-id'] === undefined ? resolveAgentId() : String(options['agent-id']),
      ...(acpLaunched && { fetchImpl: async () => ({ ok: true, json: () => acpBridge('status') }) }),
    }))
  } catch (error) { die(error.message, 2) }
} else if (command === 'status' || command === 'identity') {
  print(await identity())
} else if (command === 'store-path') {
  console.log(await storeDir())
} else if (command === 'selection') {
  const { dir, selection } = await readState()
  print({ store: dir, selection })
} else if (command === 'list' || command === 'queue' || command === 'context') {
  const live = await identity(false)
  const { dir, store, selection, withdrawn } = await readState()
  const agentId = String(options['agent-id'] || resolveAgentId() || '') || null
  let host = null
  if (options.url !== undefined) {
    try { host = previewHost(String(options.url)) } catch (error) { die(error.message, 2) }
  }
  const scope = { agentId, port: options.port, host, all: !!options.all, live }
  const openPins = scopedPins(store.pins || [], scope)
    .filter((pin) => pin.status === 'open')
    .sort((a, b) => Number(a.id.match(/\d+$/)?.[0]) - Number(b.id.match(/\d+$/)?.[0]))
  const pins = openPins.map((pin) => pinRecord(pin, dir))
  const output = {
    bridge: live,
    store: dir,
    agentId,
    withdrawn: scopedWithdrawn(withdrawn, scope),
    open: pins,
  }
  if (command === 'context') {
    const at = Date.parse(selection?.at || '')
    output.selection = at && Date.now() - at <= 15 * 60_000
      && (!host || hostOf(selection?.url) === host)
      && (!scope.port || matchesPort(selection?.url, scope.port))
      && (!agentId || ownsOwnerless(selection?.url, agentId, live)) ? selection : null
  }
  print(output)
  if (command === 'context' && live && !scope.all) await markPickedUp(openPins, agentId)
} else if (command === 'show') {
  const reference = positionals[0]
  if (!reference) die('show requires a pill number or nudge id')
  const { dir, store, withdrawn } = await readState()
  const pin = resolveReference(store.pins || [], reference)
  if (!pin) {
    const number = Number(String(reference).replace(/^(?:#|pin_|nudge_)/, ''))
    const removed = withdrawn.find((item) => item.id === reference || item.label === number)
    if (removed) { print({ ...removed, status: 'withdrawn' }); process.exit(0) }
    die(`Nudge ${reference} not found`, 3)
  }
  print(pinRecord(pin, dir))
  if (pin.status === 'open') await markPickedUp([pin], String(options['agent-id'] || resolveAgentId() || '') || null)
} else if (command === 'resolve') {
  const reference = positionals[0]
  if (!reference) die('resolve requires a pill number or nudge id')
  const before = await readState()
  const pin = resolveReference(before.store.pins || [], reference)
  if (!pin) die(`Nudge ${reference} not found`, 3)
  if (pin.status !== 'open') die(`${pin.id} is already resolved`, 4)
  await request(`/comments/${pin.id}/resolve`, { method: 'POST' })

  const waitMs = Math.max(0, Number(options['wait-evidence'] ?? 4000))
  let evidence = pin.screenshot ? 'pending' : 'not_required'
  let after = null
  if (pin.screenshot && waitMs) {
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      const current = await readState()
      const resolved = current.store.pins?.find((candidate) => candidate.id === pin.id)
      if (resolved?.screenshotAfter) {
        evidence = 'captured'
        after = path.join(current.dir, resolved.screenshotAfter)
        break
      }
      await sleep(200)
    }
  }
  print({ id: pin.id, resolved: true, evidence, after })
} else {
  usage()
  die(`Unknown command: ${command}`)
}
