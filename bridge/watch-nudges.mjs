// Monitor feed: emit one line per NEW open pin (agent wake-up) — EVENT-DRIVEN.
// fs.watch on the store file fires the instant the bridge writes (wake latency
// ~ms instead of the old 1 s python poll); a slow fallback poll covers editors/
// filesystems that drop watch events. Also heartbeats the bridge every 2 s so
// the extension can show the honest green ("agent live").
// First pass seeds silently: existing open pins are not "new".
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws' // resolves via bridge/node_modules (this file lives in bridge/)
import { discoverPreviews, nextPreviewHosts, previewHost } from '../agent/preview-hosts.mjs'
import {
  resolveAgentId,
  resolveAgentRuntime,
  resolveAgentSurface,
  resolveStoreDir,
  resolveWake,
  wakeText,
} from '../agent/runtime.mjs'
import { matchesThread, readThread, threadKey } from '../agent/t3-status.mjs'
import { createCodexWake } from '../agent/codex-wake.mjs'

const STORE_DIR = resolveStoreDir()
const PORT = Number(process.env.NUDGE_PORT || 4700) // the bridge is port-configurable — its clients must be too
const STORE = path.join(STORE_DIR, 'store.json')
const scopedProject = process.env.NUDGE_PROJECT || null
const explicitHost = process.env.NUDGE_PREVIEW_URL ? previewHost(process.env.NUDGE_PREVIEW_URL) : null
const jsonWake = process.env.NUDGE_WATCH_JSON === '1'
let previewHosts = jsonWake ? [] : null
// Codex: the line below reaches nobody, the session's own queue does. Set by the
// CLI after it checked that queue; a failed hand-over shows as pull until one works.
const wakeCodex = process.env.NUDGE_CODEX_THREAD && createCodexWake({
  thread: process.env.NUDGE_CODEX_THREAD,
  onState: (ok, error) => {
    IDENTITY.wake = ok ? 'push' : 'pull'
    if (!ok) console.error('[nudge-watch] Codex did not take the wake:', error.message)
  },
})
function announce(kind, id, url, mine, text) {
  if (wakeCodex && mine && ownsPreview(url)) wakeCodex(wakeText({ kind, id, project: scopedProject || process.cwd() }))
  if (!jsonWake) { console.log(text); return }
  // An ACP turn requires proof that this exact session still owns the URL.
  if (mine && ownsPreview(url)) console.log(JSON.stringify({ kind, id }))
}
const seen = new Set()
const seenId = new Set() // ids ever woken for — a later key on a known id = an amendment
let first = true

function scan() {
  let pins
  try { pins = JSON.parse(fs.readFileSync(STORE, 'utf8')).pins }
  catch (error) {
    // When the bridge has never stored a prompt, seed an empty baseline now.
    // The first browser event must not be mistaken for an existing prompt.
    if (error.code !== 'ENOENT' || !first) return
    pins = []
  }
  scanPins(pins)
  scanWithdrawn()
}

// ---------- withdrawals ("the user pressed ×") ----------
// A discarded nudge is ABSENT from the store, and absence never fires scanPins —
// which is exactly why a cancel used to reach the agent never (2026-07-29). Two
// carriers now: the bridge's `withdrawn` WS frame (fast path, below) and the
// marker file the store leaves behind (this pass — covers NUDGE_NO_WS, a bridge
// restart, and a watcher that was down for the moment of the click).
const seenGone = new Set()
function announceWithdrawn({ id, label, url, owner, at }) {
  if (!id || seenGone.has(id)) return
  seenGone.add(id)
  // same ownership gate as the wake path: only the agent this nudge belonged to
  // is told to stop. Ownerless (offline arrival) falls back to the global gate.
  const mine = !!(owner?.session && MY_SESSION && owner.session === MY_SESSION)
  const ownerless = !owner?.session
  if (first || !(mine || (ownerless && isOwner !== false && ownsPreview(url)))) return
  // only meaningful for a nudge THIS watcher actually woke for — otherwise the
  // agent never had it and a "stop" line would be noise about unknown work
  if (!seenId.has(id)) return
  const when = at ? ` (${String(at).slice(11, 16)})` : ''
  announce('withdrawn', id, url, mine, `Nudge ${id}${label ? ` (#${label})` : ''} WITHDRAWN${when} — the user discarded it. Stop work on it IMMEDIATELY, do not commit, do not resolve. ${url || ''}`.trim())
}
function scanWithdrawn() {
  let files
  try { files = fs.readdirSync(path.join(STORE_DIR, 'inbox')) } catch { return } // no inbox yet
  for (const f of files) {
    const id = f.match(/^((?:pin|nudge)_\d+)\.withdrawn\.md$/)?.[1]
    if (!id || seenGone.has(id) || !seenId.has(id)) continue
    let md = ''
    try { md = fs.readFileSync(path.join(STORE_DIR, 'inbox', f), 'utf8') } catch { continue }
    announceWithdrawn({
      id,
      label: md.match(/^# \S+ \(#(\d+)\)/m)?.[1] || null,
      url: md.match(/^- url: (.+)$/m)?.[1] || '',
      owner: { session: md.match(/^- session: (.+)$/m)?.[1] || null },
      at: md.match(/^- withdrawn: (.+)$/m)?.[1] || null,
    })
  }
}
// ORIGIN-AWARE wake: a nudge is stamped by the bridge with the agent that owns
// its host (localhost:port). Wake for a pin if it belongs to ME — a parallel
// dev server's nudges thus reach only its own agent. A nudge without a
// session-level owner (offline arrival, pid-keyed agent) falls back to the old
// global gate (the owner watcher wakes). 2026-07-07.
const MY_SESSION = resolveAgentId()
const MY_THREAD = threadKey(process.env.T3CODE_THREAD_ID)
function ownsPreview(url) {
  if (previewHosts === null) return true
  try { return previewHosts.includes(previewHost(url)) } catch { return false }
}
function scanPins(pins) {
  for (const p of pins) {
    // a fresh nudge AND every amendment must wake: fold the latest amendment's
    // timestamp into the key so a touched pin looks "new" again (recycled ids
    // must still wake too — 2026-07-04 lesson)
    const lastAmend = p.amendments?.length ? p.amendments[p.amendments.length - 1] : null
    const key = p.id + (p.createdAt || '') + (lastAmend?.at || '')
    if (p.status !== 'open' || seen.has(key) || p.ownerUnavailable || !matchesThread(p, MY_THREAD)) continue
    const isAmendWake = seenId.has(p.id) // known id, new key -> the user appended a follow-up
    seen.add(key); seenId.add(p.id)
    const mine = !!(p.owner?.session && MY_SESSION && p.owner.session === MY_SESSION)
    const ownerless = !p.owner?.session // no session-level owner -> use the global gate
    if (!first && (mine || (ownerless && isOwner !== false && ownsPreview(p.url)))) {
      if (isAmendWake && lastAmend) {
        announce('amended', p.id, p.url, mine, `Nudge ${p.id} amended: ${lastAmend.text.slice(0, 120)} — ${p.url}`)
      } else {
        const sel = p.target?.selector || '?'
        // a page-declared unit names itself; an intent turns even an empty
        // nudge into a work order ("New round" on two variants needs no words)
        const units = p.units?.length ? p.units.map(u => `${u.label} [${u.id}]`).join(' + ').slice(0, 200) : null
        if (p.intent) {
          announce('new', p.id, p.url, mine, `New nudge ${p.id} · intent ${p.intent.id} (${p.intent.label}) on ${units}${p.text ? `: ${p.text.slice(0, 120)}` : ''} — ${p.url}`)
        } else {
          const text = p.text ? p.text.slice(0, 120) : '[mark only — the user will reference it in chat]'
          announce('new', p.id, p.url, mine, `New nudge ${p.id}: ${text} @ ${units || sel} — ${p.url}`)
        }
      }
    }
  }
  first = false
}

// Identity pack: everything a human needs to RECOGNIZE this session in the
// toolbar dropdown — self-chosen/auto label, project + git branch, host
// (Zed/CLI), start time, session id, and the thread's FIRST USER MESSAGE
// (optionally read from a native transcript when an adapter exposes one).
const SINCE = Date.now()
// OPT-IN FENCE (G-5): a session appears in the extension ONLY after the user
// invoked groundworks-nudge there — that path sets the topic label. Without a deliberate
// NUDGE_AGENT_LABEL this watcher refuses to run, so accidental arming by
// eager agents is physically impossible (no default dir+pid label any more).
if (!process.env.NUDGE_AGENT_LABEL) {
  console.error('[nudge-watch] refused: NUDGE_AGENT_LABEL is required; arm only through groundworks-nudge.')
  process.exit(1)
}
if (!MY_SESSION) {
  console.error('[nudge-watch] refused: no agent identity; set NUDGE_AGENT_ID or use a supported runtime adapter.')
  process.exit(1)
}
const LABEL = process.env.NUDGE_AGENT_LABEL
function gitBranch(cwd) {
  try { return execSync('git branch --show-current', { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null } catch { return null }
}
function firstMessage() {
  try {
    const sid = process.env.CLAUDE_CODE_SESSION_ID
    if (!sid) return null
    const slug = process.cwd().replace(/\//g, '-')
    const f = path.join(os.homedir(), '.claude', 'projects', slug, `${sid}.jsonl`)
    const fd = fs.openSync(f, 'r')
    const buf = Buffer.alloc(262144)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    fs.closeSync(fd)
    for (const line of buf.subarray(0, n).toString('utf8').split('\n')) {
      try {
        const j = JSON.parse(line)
        const c = j.message?.content
        if (j.type === 'user' && c) {
          const t = ((typeof c === 'string' ? c : c.find?.(x => x.type === 'text')?.text) || '').trim()
          if (t && !t.startsWith('<')) return t.slice(0, 90)
        }
      } catch { /* partial line */ }
    }
  } catch { /* no transcript (non-Claude host) */ }
  return null
}
// wake mode = can a new nudge START this agent by itself, or does it wait to be
// PULLED? The runtime adapter passes NUDGE_WAKE from an actual capability.
// Missing or invalid values stay pull; an editor name never implies push.
const WAKE = resolveWake()
const RUNTIME = resolveAgentRuntime()
const SURFACE = resolveAgentSurface()
const IDENTITY = {
  label: LABEL, pid: process.pid, since: SINCE,
  session: MY_SESSION,
  // A project-scoped watcher names the worktree it serves, not the directory
  // the session happened to start in (a session in the main checkout can
  // watch a task worktree; the toolbar must not say "main" for it).
  project: path.basename(scopedProject || process.cwd()),
  branch: gitBranch(scopedProject || process.cwd()),
  host: SURFACE,
  runtime: RUNTIME,
  surface: SURFACE,
  wake: WAKE, // 'push' = autonomous wake (Zed) · 'pull' = surfaces on next prompt (CLI)
  firstMsg: firstMessage(),
}
// STANDBY instead of exit (0.16.0): losers keep heartbeating silently — the
// bridge keeps a roster and the user picks the owner in the toolbar dropdown.
// Only the owner prints wake lines; being (re)chosen prints ONE line so the
// session knows it is on duty again.
let isOwner = null // unknown until the first reply

// Lifecycle (the user's rule: inactive sessions get KILLED, stale names must vanish).
// Three tripwires, checked every 5 s / per heartbeat:
// 1) orphaned — the session process died, we got re-parented to launchd: exit
// 2) replaced — the SAME session armed a newer watcher (bridge tells us): exit
// 3) abandoned — standby AND the session transcript idle > 60 min: exit
//    (the OWNER never idle-exits: it is the chosen wake channel)
const TRANSCRIPT = process.env.CLAUDE_CODE_SESSION_ID
  ? path.join(process.env.HOME || '', '.claude', 'projects', process.cwd().replace(/\//g, '-'), `${process.env.CLAUDE_CODE_SESSION_ID}.jsonl`)
  : null
setInterval(() => {
  if (process.ppid === 1) process.exit(0) // orphan
  if (isOwner === false && TRANSCRIPT) {
    try { if (Date.now() - fs.statSync(TRANSCRIPT).mtimeMs > 60 * 60_000) process.exit(0) } catch { /* keep running */ }
  }
}, 5000)
// Preview ownership: which local app hosts this session serves. Discovery walks
// processes (lsof) and can take seconds, so it no longer runs inside every 2 s
// heartbeat: a timed-out pass reported NO hosts, the bridge dropped this
// session's claim and the tab said "no agent listening" for that beat
// (2026-12-13). Now one pass at start, then a child process every 10 s that
// never blocks the wake loop. An incomplete pass (an inspection failed) never
// shrinks the last complete answer; it may only add hosts it proved.
const DISCOVERY_MS = Number(process.env.NUDGE_DISCOVERY_MS || 10_000)
const PREVIEW_HOSTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../agent/preview-hosts.mjs')
let discovering = false
function refreshHosts() {
  if (discovering || !scopedProject || explicitHost) return
  discovering = true
  execFile(process.execPath, [PREVIEW_HOSTS, '--project', scopedProject], { timeout: 20_000, maxBuffer: 64_000 }, (error, output) => {
    discovering = false
    if (error) return // a failed pass is unknown, not "no previews"
    try {
      const found = JSON.parse(output)
      if (!Array.isArray(found?.hosts)) return
      previewHosts = nextPreviewHosts(previewHosts, found)
      IDENTITY.hosts = previewHosts
    } catch { /* malformed output keeps the last answer */ }
  })
}
if (explicitHost) previewHosts = [explicitHost]
else if (scopedProject) {
  try { previewHosts = discoverPreviews({ cwd: scopedProject }).previews.map(preview => preview.host) } catch { previewHosts = [] }
  setInterval(refreshHosts, DISCOVERY_MS)
}
if (scopedProject || explicitHost) IDENTITY.hosts = previewHosts
// Sample activity independently from heartbeats. One outstanding request at most,
// even if the T3 service stalls. A failed sample clears the previous status.
if (process.env.T3CODE_THREAD_ID && process.env.NUDGE_T3_STATUS !== '0' && (scopedProject || explicitHost)) {
  IDENTITY.threadId = process.env.T3CODE_THREAD_ID
  const updateThread = async () => {
    IDENTITY.thread = previewHosts?.length ? await readThread(process.env.T3CODE_THREAD_ID) : null
    const active = IDENTITY.thread && IDENTITY.thread.state !== 'idle'
    setTimeout(updateThread, active ? 4000 : 12000).unref()
  }
  void updateThread()
}

function heartbeat() {
  fetch(`http://127.0.0.1:${PORT}/agent/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(IDENTITY),
    signal: AbortSignal.timeout(1000),
  })
    .then(r => r.json())
    .then(({ owner, replaced }) => {
      if (replaced) process.exit(0) // same session armed a newer watcher
      if (!jsonWake && owner === true && isOwner === false) console.log('Watch channel taken over — this session is now the owner.')
      isOwner = owner !== false
    })
    .catch(() => { /* bridge down — the icon shows it */ })
}

scan()
heartbeat()
setInterval(heartbeat, 2000)
setInterval(scan, 5000) // safety net — WS push and watch events are the fast paths

// ---------- fast path: WS push from the bridge (in-memory, no FSEvents
// coalescing, no debounce). fs.watch + poll stay as fallbacks; the `seen`
// set dedups across all three paths. Disable via NUDGE_NO_WS=1 (benchmarks).
if (!process.env.NUDGE_NO_WS) connectPush()
function connectPush() {
  let sock
  try { sock = new WebSocket(`ws://127.0.0.1:${PORT}`) } catch { return setTimeout(connectPush, 1500) }
  sock.on('open', () => sock.send(JSON.stringify({ type: 'hello', role: 'agent' })))
  sock.on('message', (m) => {
    try {
      const j = JSON.parse(m)
      if (j.type === 'pins') scanPins(j.pins)
      if (j.type === 'withdrawn') announceWithdrawn(j) // the user pulled it — say so NOW, not on the next poll
    } catch { /* ignore */ }
  })
  sock.on('close', () => setTimeout(connectPush, 1500))
  sock.on('error', () => { try { sock.close() } catch { /* dying */ } })
}

let debounce
const arm = () => {
  try {
    fs.watch(STORE_DIR, (_ev, file) => {
      if (file && file !== 'store.json') return
      clearTimeout(debounce)
      debounce = setTimeout(scan, 10) // writes are ATOMIC (rename) since bridge 0.8 — tiny settle only
    })
  } catch { /* dir may not exist yet — fallback poll carries us until it does */ }
}
if (fs.existsSync(STORE_DIR)) arm()
else {
  const retry = setInterval(() => { if (fs.existsSync(STORE_DIR)) { clearInterval(retry); arm() } }, 2000)
}
