#!/usr/bin/env node
/**
 * Nudge bridge — entry point. One process, two surfaces over one GLOBAL store:
 *  - HTTP on NUDGE_PORT (default 4700): extension posts prompts/selection,
 *    /.identity pairing, /demo test page. Store-lease or listen failures stop
 *    startup; launchers must verify identity instead of trusting an occupied port.
 *  - WebSocket (same port): pushes the pin list + agentLive to connected
 *    extensions on every change (badge, feed, status circle).
 * The agent side uses the runtime-neutral CLI to read the shared store and
 * resolves via HTTP. Lifecycle: Chrome starts this
 * detached via native-host.mjs; session hooks are the fallback. Logs -> stderr.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import crypto from 'node:crypto'
import * as store from './store.mjs'
import { acquireStoreLease } from './lease.mjs'
import { ORIGIN_OK, admissionError, readJsonBody } from './http-boundary.mjs'
import { execFile } from 'node:child_process'
import { previewHost } from '../agent/preview-hosts.mjs'

import { matchesThread, threadKey, threadStatus } from '../agent/t3-status.mjs'

const VERSION = '0.26.0'
const PORT = Number(process.env.NUDGE_PORT || 4700)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const log = (...a) => console.error('[nudge-bridge]', ...a)
let lease
try { lease = acquireStoreLease(store.STORE_DIR) } catch (error) {
  log(`refusing to start without the canonical store lease: ${error.message}`)
  process.exit(2)
}
process.on('exit', () => lease.release())
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { lease.release(); process.exit(0) })

// ---------- HTTP surface (extension side) ----------
// CORS: localhost origins ONLY. A wildcard here would let EVERY visited website
// read /selection (DOM excerpts + screenshots of the open app), /comments and
// /shots/*. Do not depend on browser-specific private-network protections.
// No Origin header (curl, same-origin) needs no CORS; Host is still validated.
const opaqueToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null
function sanitizeBrowserSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null
  const browser = typeof source.browser === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(source.browser) ? source.browser : null
  const session = opaqueToken(source.session), tab = opaqueToken(source.tab), document = opaqueToken(source.document)
  return browser && session && tab && document ? { browser, session, tab, document } : null
}
function corsFor(req) {
  const origin = req.headers.origin
  if (!origin || !ORIGIN_OK.test(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  }
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', ...res.cors })
  res.end(JSON.stringify(obj))
}
const MAX_BODY = Number(process.env.NUDGE_MAX_BODY || 40e6)
function readBody(req, res, onJson) {
  readJsonBody(req, res, MAX_BODY, json, onJson)
}
const httpServer = http.createServer((req, res) => {
  try { handle(req, res) } catch (e) {
    log('handler error', e.message)
    try { json(res, 500, { error: 'internal' }) } catch { /* headers already sent */ }
  }
})
function handle(req, res) {
  const rejected = admissionError(req)
  if (rejected) return json(res, 403, { error: rejected })
  res.cors = corsFor(req)
  const url = new URL(req.url, `http://localhost:${PORT}`)
  if (req.method === 'OPTIONS') { res.writeHead(204, res.cors); return res.end() }
  if (req.method === 'GET' && url.pathname === '/.identity') {
    // global view for tooling/hooks: the DEFAULT owner (per-host owners live in
    // the WS snapshot each tab receives). `?host=` asks for a specific host.
    const qHost = url.searchParams.get('host') || ''
    const gOwner = ownerForHost(qHost)
    // routes: for every open localhost tab, WHO owns it right now — the map that
    // lets a watcher tell the user "I own localhost:5175" and match it to the
    // toolbar. viaFallback = the returned owner came from newest-wins, NOT from a
    // live explicit pick (per-host or '*'). Derived from the ACTUAL resolution:
    // a pick whose agent just died still sits in chosenByHost until the 5 s sweep,
    // while ownerForHost already falls back — has(h) would lie in that window.
    const fresh = freshAgents()
    const pickAlive = (h) => { const k = chosenByHost.get(h) || chosenByHost.get('*'); return !!k && fresh.some(a => agentKey(a) === k) }
    const tabHosts = [...new Set([...wss.clients].map(c => hostOf(c.meta?.url || '')).filter(Boolean))]
    const routes = tabHosts.map(h => { const o = ownerForHost(h); const claimed = !!o?.hosts?.includes(h); return { host: h, owner: o ? { label: o.label, session: o.session, wake: o.wake } : null, viaFallback: !pickAlive(h) && !claimed, via: pickAlive(h) ? 'selection' : claimed ? 'worktree' : 'fallback' } })
    return json(res, 200, { app: 'groundworks-nudge', version: VERSION, capabilities: { sourceBoundEvidence: 1, submissionIdempotency: 1, lifecycleIdentity: 1 }, workspace: path.dirname(store.STORE_DIR), store: store.STORE_DIR, agentLive: !!gOwner, agentLabel: gOwner?.label || null, agentWake: gOwner?.wake || null, agents: agentsForClient(qHost), owners: [...chosenByHost], routes, tabs: [...wss.clients].map(c => c.meta).filter(Boolean) })
  }
  // Agent heartbeat: a live watcher (watch-nudges.mjs) checks in every ~2 s. This is
  // what lets the extension show the HONEST green ("a prompt gets acted on now")
  // instead of just "bridge reachable".
  if (req.method === 'POST' && url.pathname === '/agent/heartbeat')
    return readBody(req, res, (who) => { // readBody = 400 on non-JSON, 413 past MAX_BODY
      // identity required since 0.15.x — and TYPED: pid/since must be finite
      // numbers or roster keys and owner election degrade into NaN comparisons
      if (!Number.isFinite(who?.pid) || !Number.isFinite(who?.since))
        return json(res, 400, { error: 'heartbeat needs {label, pid:number, since:number}' })
      // ONE roster entry per session: keyed by session id (pid as fallback).
      // An OLDER watcher of a session that armed a newer one is told to die.
      const key = who.session ? `s:${String(who.session).slice(0, 128)}` : `p:${who.pid}`
      const existing = roster.get(key)
      if (existing && existing.pid !== who.pid && existing.since > who.since)
        return json(res, 200, { ok: true, owner: false, replaced: true })
      let hosts = null
      if (who.hosts !== undefined) {
        if (!Array.isArray(who.hosts) || who.hosts.length > 64) return json(res, 400, { error: 'hosts must be an array of local app hosts' })
        try { hosts = [...new Set(who.hosts.map(host => {
          if (typeof host !== 'string' || host.length > 259 || previewHost(`http://${host}`) !== host.replace(/^127\.0\.0\.1(?=:|$)/, 'localhost')) throw new Error('invalid host')
          return previewHost(`http://${host}`)
        }))] } catch { return json(res, 400, { error: 'invalid local app host' }) }
      } else hosts = existing?.pid === who.pid ? existing.hosts : null
      const thread = threadStatus(who.thread)
      const activeKey = threadKey(thread?.href.split('/').at(-1))
      const originalKey = threadKey(who.threadId) || activeKey
      roster.set(key, {
        label: String(who.label || '?').slice(0, 60), pid: who.pid, since: who.since,
        session: who.session ? String(who.session).slice(0, 128) : null,
        project: who.project ? String(who.project).slice(0, 60) : null,
        branch: who.branch ? String(who.branch).slice(0, 60) : null,
        host: who.host ? String(who.host).slice(0, 20) : null,
        runtime: who.runtime ? String(who.runtime).slice(0, 20) : null,
        surface: who.surface ? String(who.surface).slice(0, 20) : null,
        // wake mode: does a new nudge START this agent (push) or wait to be
        // pulled on the next prompt (pull)? Missing/invalid is always pull, so
        // the extension never claims an autonomous wake a session cannot do.
        wake: who.wake === 'push' ? 'push' : 'pull',
        hosts,
        thread: activeKey === originalKey ? thread : null, threadKey: originalKey,
        firstMsg: String(who.firstMsg || '').slice(0, 90) || null,
        lastSeen: Date.now(),
      })
      if (who.hosts === undefined) refreshLegacyHosts(key, who.pid)
      // Push whenever the visible session list OR the ownership map changed — a
      // new session must reach the Switch-session dropdown at once
      // (2026-07-06); ownership is per-host now, no single global owner.
      if (rosterSig() !== lastBroadcastSig) pushSnapshot()
      return json(res, 200, { ok: true, owner: agentOwnsAnything(roster.get(key)) })
    })
  // toolbar dropdown: the user picks which session owns a given LOCALHOST. The
  // extension sends its own location.host, so a pick on localhost:5186 routes
  // that origin's nudges to the chosen agent; no host = the machine-wide default.
  if (req.method === 'POST' && url.pathname === '/agent/owner')
    return readBody(req, res, ({ pid, session, host }) => {
      // pick by SESSION id (stable) when given, pid only as fallback — a re-armed
      // session (new watcher pid) stays selectable (2026-07-06)
      const target = freshAgents().find(a => (session && a.session === session) || a.pid === pid)
      if (!target) return json(res, 404, { error: 'no such live agent' })
      const h = host ? normHost(String(host).slice(0, 259)) : '*'
      chosenByHost.set(h, agentKey(target))
      log(`owner chosen: ${target.label} for ${h}`)
      pushSnapshot()
      json(res, 200, { ok: true, owner: target.label, host: h })
    })
  if (req.method === 'GET' && url.pathname === '/comments')
    return json(res, 200, store.getPins().map(pin => ({ ...store.pinSummary(pin), afterEvidence: evidenceFor(pin) })))
  if (req.method === 'GET' && url.pathname === '/demo') {
    try {
      const html = fs.readFileSync(path.join(HERE, 'demo.html'))
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(html)
    } catch { return json(res, 404, { error: 'demo page missing' }) }
  }
  // Current selection — set on every element pick (no send needed), read by the
  // agent hook to answer "what is marked right now".
  if (req.method === 'GET' && url.pathname === '/selection')
    return json(res, 200, store.getSelection() || {})
  if (req.method === 'POST' && url.pathname === '/selection')
    return readBody(req, res, (payload) => {
      if (payload?.browserSource != null && !sanitizeBrowserSource(payload.browserSource)) return json(res, 400, { error: 'invalid_browser_source' })
      const sel = store.setSelection(payload)
      if (sel.error) return json(res, 409, { error: sel.error })
      json(res, 200, { ok: true, at: sel.at })
    })
  if (req.method === 'POST' && url.pathname === '/comments')
    return readBody(req, res, (payload) => {
      if (payload?.browserSource != null && !sanitizeBrowserSource(payload.browserSource)) return json(res, 400, { error: 'invalid_browser_source' })
      // owner is decided server-side by the nudge's HOST (its localhost:port =
      // which agent owns that dev server) — a client-sent payload.owner is never
      // read, so provenance can't be spoofed
      if (payload?.submissionId != null || payload?.submissionCreatedAt != null) {
        const result = store.submitPin(payload, ownerStamp(hostOf(payload.url)))
        if (result.error) return json(res, result.error === 'submission_conflict' ? 409 : 400, { error: result.error })
        if (!result.replay) log(`stored ${result.id}: "${result.pin.text.slice(0, 60)}" @ ${result.pin.target?.selector || result.pin.url}${result.pin.owner ? ` [${result.pin.owner.label}]` : ''}`)
        return json(res, result.replay ? 200 : 201, { id: result.id, replay: result.replay, withdrawn: result.withdrawn })
      }
      const pin = store.addPin(payload, ownerStamp(hostOf(payload.url)))
      if (pin.error) return json(res, 400, { error: pin.error })
      log(`stored ${pin.id}: "${pin.text.slice(0, 60)}" @ ${pin.target?.selector || pin.url}${pin.owner ? ` [${pin.owner.label}]` : ''}`)
      json(res, 201, { id: pin.id })
    })
  const m = url.pathname.match(/^\/comments\/((?:pin|nudge)_\d+)\/resolve$/)
  if (req.method === 'POST' && m)
    // offline-created nudges are attributed on resolve to the owner of THEIR host
    return store.resolvePin(m[1], ownerStamp(hostOf(store.getPin(m[1])?.url))) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'not found' })
  // the agent read an open nudge: the page can say "picked up" instead of a bare
  // "working". Body: {session}; only the owning session (or anyone for an
  // ownerless nudge) counts, and only the first read.
  const mpu = url.pathname.match(/^\/comments\/((?:pin|nudge)_\d+)\/picked-up$/)
  if (req.method === 'POST' && mpu)
    return readBody(req, res, (body) => {
      const session = typeof body?.session === 'string' ? body.session : ''
      const reader = session && freshAgents().find(a => a.session === session)
      const pin = store.getPin(mpu[1])
      const identity = stamp(reader, hostOf(pin?.url))
      if (body?.threadKey && !matchesThread(pin, body.threadKey)) return json(res, 409, { error: 'not_owner' })
      const r = store.markPickedUp(mpu[1], session, identity)
      if (r.pin) { if (r.changed) log(`picked up ${mpu[1]}`); return json(res, 200, { ok: true, pickedUpAt: r.pin.pickedUpAt }) }
      json(res, r.error === 'not_found' ? 404 : 409, { error: r.error })
    })
  // append a follow-up to an OPEN nudge (History "+ amend") — re-wakes its agent
  const mam = url.pathname.match(/^\/comments\/((?:pin|nudge)_\d+)\/amend$/)
  if (req.method === 'POST' && mam)
    return readBody(req, res, ({ text, author }) => {
      const r = store.amendPin(mam[1], { text, author })
      if (r.pin) { log(`amended ${mam[1]}: "${String(text).slice(0, 60)}"`); return json(res, 200, { ok: true, amendments: r.pin.amendments.length }) }
      const code = r.error === 'not_found' ? 404 : r.error === 'resolved' ? 409 : 400
      json(res, code, { error: r.error })
    })
  // discard from the queue popover (×) — remove entirely, not a work outcome.
  // A nudge reaches its agent in milliseconds, so this is almost always a
  // WITHDRAWAL of running work, not a tidy-up: answer with WHO was told, so the
  // toolbar can say "agent informed" instead of a hopeful "dismissed".
  const md = url.pathname.match(/^\/comments\/((?:pin|nudge)_\d+)$/)
  if (req.method === 'DELETE' && md) {
    const target = store.getPin(md[1])
    // Withdrawal follows the original session, not today's host selection.
    // Legacy ownerless work has no unique recipient: its event/marker is still
    // delivered, but an acknowledgement must not invent one from the roster.
    const owner = target?.owner?.session ? freshAgents().find(a => a.session === target.owner.session && matchesThread(target, a.threadKey)) : null
    const pin = store.deletePin(md[1])
    if (!pin) return json(res, 404, { error: 'not found' })
    // only an open nudge can be in flight; a resolved one is nobody's work
    const notified = !!owner && pin.status === 'open'
    log(`discarded ${pin.id}${notified ? ` — withdrawal sent to ${owner.label}` : ' — no live recipient confirmed'}`)
    return json(res, 200, { ok: true, notified, agent: notified ? owner.label : null, wake: notified ? owner.wake : null })
  }
  const ma = url.pathname.match(/^\/comments\/((?:pin|nudge)_\d+)\/after$/)
  if (req.method === 'POST' && ma)
    return readBody(req, res, ({ screenshot, requestId, browserSource }) => {
      const legacyPin = store.getPin(ma[1])
      if (legacyPin && !legacyPin.browserSource) {
        const legacy = store.attachAfterShot(ma[1], screenshot)
        if (legacy.error) return json(res, 409, { error: legacy.error })
        return json(res, 200, { ok: true, duplicate: legacy.duplicate })
      }
      const request = pendingCaptures.get(requestId)
      const completed = completedCaptures.get(requestId)
      const source = sanitizeBrowserSource(browserSource)
      const digest = typeof screenshot === 'string' ? crypto.createHash('sha256').update(screenshot).digest('hex') : null
      if (completed && completed.expiresAt >= Date.now() && completed.id === ma[1] && sameSource(completed.browserSource, source) && completed.digest === digest && legacyPin?.screenshotAfter) return json(res, 200, { ok: true, duplicate: true })
      if (!request || request.id !== ma[1] || request.expiresAt < Date.now() || !sameSource(request.browserSource, source) || !eligibleClient(request.ws, legacyPin)) return json(res, 409, { error: 'capture_request_conflict' })
      const pin = store.attachAfterShot(ma[1], screenshot, { browserSource: source, expectedBrowserSource: legacyPin.browserSource })
      if (pin.error) return json(res, 409, { error: pin.error })
      pendingCaptures.delete(requestId)
      completedCaptures.set(requestId, { id: request.id, browserSource: source, digest, expiresAt: Date.now() + 30_000 })
      log(`evidence captured for ${pin.pin.id}`)
      json(res, 200, { ok: true, duplicate: pin.duplicate })
    })
  const ms = url.pathname.match(/^\/shots\/([\w.-]+\.(?:png|jpg))$/)
  if (req.method === 'GET' && ms) {
    try {
      const img = fs.readFileSync(path.join(store.SHOTS_DIR, ms[1]))
      res.writeHead(200, { 'Content-Type': ms[1].endsWith('.jpg') ? 'image/jpeg' : 'image/png', ...res.cors })
      return res.end(img)
    } catch { return json(res, 404, { error: 'not found' }) }
  }
  json(res, 404, { error: 'not found' })
}
httpServer.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    // A listener may be unrelated or incompatible. Only lifecycle identity
    // verification can establish a healthy bridge; binding failure cannot.
    log(`port ${PORT} is occupied; bridge startup failed`)
  } else log('http error', e)
  lease.release(); process.exit(1)
})
httpServer.listen(PORT, '127.0.0.1', () => {
  log(`http://localhost:${PORT} (demo: /demo) - store: ${store.STORE_DIR}`)
  const pruned = store.pruneResolved()
  if (pruned) log(`pruned ${pruned} resolved pins (>7d) from the store`)
  const prunedW = store.pruneWithdrawn()
  if (prunedW) log(`pruned ${prunedW} withdrawal markers (>24h) from the inbox`)
  store.pruneReceipts()
})

// ---------- agent roster + ORIGIN-AWARE ownership ----------
// A nudge belongs to the agent that owns ITS HOST (localhost:5186 = worktree B).
// Ownership is per-host so parallel dev servers each route to their own agent
// (2026-07-07). `chosenByHost` holds the manual per-localhost picks; the
// '*' key is the machine-wide default; with nothing assigned it degrades to the
// old single-owner behaviour (newest fresh agent owns every host).
const roster = new Map() // pid -> full identity + lastSeen (standby sessions incl.)
const chosenByHost = new Map() // host -> agentKey ('*' = default for un-picked hosts)
const legacyDiscovery = new Map()
function refreshLegacyHosts(key, pid) {
  const pending = legacyDiscovery.get(key)
  if (pending?.pid === pid && Date.now() - pending.at < 10000) return
  legacyDiscovery.set(key, { pid, at: Date.now() })
  execFile(process.execPath, [path.join(HERE, '../agent/preview-hosts.mjs'), String(pid)], { timeout: 20_000, maxBuffer: 64000 }, (error, output) => {
    if (error) return
    const agent = roster.get(key)
    if (!agent || agent.pid !== pid) return
    try {
      const hosts = JSON.parse(output)
      const next = hosts.length || agent.hosts !== null ? hosts : null
      if (JSON.stringify(agent.hosts) !== JSON.stringify(next)) { agent.hosts = next; pushSnapshot() }
    } catch { /* failed discovery never broadens ownership */ }
  })
}
const agentKey = (a) => a.session ? `s:${a.session}` : `p:${a.pid}`
const freshAgents = () => { const now = Date.now(); return [...roster.values()].filter(a => now - a.lastSeen < 12_000) }
// 127.0.0.1 and localhost are the SAME dev server — normalize so a pick made on
// one spelling owns the other too (otherwise the same app splits into two hosts
// with two different owners)
const normHost = (h) => String(h || '').replace(/^127\.0\.0\.1(?=:|$)/, 'localhost')
const hostOf = (u) => { try { return normHost(new URL(u).host) } catch { return '' } }
// stable signature of the VISIBLE session list AND the ownership map — changes
// iff a session joins/leaves/renames OR a per-host owner changes; drives prompt
// dropdown updates without spamming on plain heartbeats
// Freshness-only heartbeats are silent, but every visible identity/capability
// field (especially push -> pull) must reach already connected toolbars.
const rosterSig = () => JSON.stringify([
  freshAgents().map(({ lastSeen, ...agent }) => [agentKey(agent), agent]).sort(([a], [b]) => a.localeCompare(b)),
  [...chosenByHost].sort(([a], [b]) => a.localeCompare(b)),
])
// the agent that owns a given host: per-host pick → '*' default → newest fresh
function ownerForHost(host) {
  const f = freshAgents()
  if (!f.length) return null
  const key = (host && chosenByHost.get(host)) || chosenByHost.get('*')
  if (key) { const c = f.find(a => agentKey(a) === key); if (c) return c }
  const claimed = host ? f.filter(a => a.hosts?.includes(host)) : f
  if (claimed.length) return claimed.reduce((a, b) => (b.since >= a.since ? b : a))
  const legacy = f.filter(a => a.hosts === null)
  return legacy.length ? legacy.reduce((a, b) => (b.since >= a.since ? b : a)) : null
}
// provenance stamp for a nudge on a given host — immutable once written onto a pin
const stamp = (agent, host) => agent ? {
  label: agent.label, session: agent.session, threadKey: agent.hosts?.includes(host) ? agent.threadKey : null,
} : null
const ownerStamp = (host) => stamp(ownerForHost(host), host)
// does this agent own at least one host (explicit pick, '*' default, or the newest fallback)?
function agentOwnsAnything(a) {
  const k = agentKey(a)
  if (a.hosts?.some(host => agentKey(ownerForHost(host) || {}) === k)) return true
  if ([...chosenByHost.values()].includes(k)) return true
  const fallback = ownerForHost('') // '*' default or newest
  return !!fallback && agentKey(fallback) === k
}
const agentsForClient = (host) => {
  const owner = ownerForHost(host)
  // Never publish thread links to a fallback host, a different preview or an unbound client.
  return freshAgents().map(({ thread, threadKey, ...a }) => ({
    ...a, owner: !!owner && agentKey(a) === agentKey(owner),
    ...(thread && a.hosts?.includes(host) ? { thread } : {}),
  }))
}
let lastBroadcastSig = '' // rosterSig() at the last snapshot push — compare against
// THIS (not the tick start) so a session leaving the 12 s fresh window is caught
const pushSnapshot = () => { lastBroadcastSig = rosterSig(); broadcastSnapshot() }
setInterval(() => { // an owner dying / a session leaving / ownership change -> update
  for (const [pid, a] of roster) if (Date.now() - a.lastSeen > 60_000) roster.delete(pid)
  // drop per-host picks whose agent is gone, so the host falls back cleanly
  const liveKeys = new Set(freshAgents().map(agentKey))
  for (const [h, k] of chosenByHost) if (!liveKeys.has(k)) chosenByHost.delete(h)
  if (rosterSig() !== lastBroadcastSig) pushSnapshot()
}, 5000)

// ---------- WebSocket surface (live sync to the extension) ----------
const wss = new WebSocketServer({
  server: httpServer,
  // Clients send only small hello/identity frames. Images and prompts use the
  // separately bounded HTTP surface; they never need a large inbound WS frame.
  maxPayload: 64 * 1024,
  verifyClient: ({ req }) => !admissionError(req),
})
const pendingCaptures = new Map()
const completedCaptures = new Map()
const currentDocuments = new Map()
const sameSource = (expected, actual) => !!sanitizeBrowserSource(expected) && !!sanitizeBrowserSource(actual) && ['browser', 'session', 'tab', 'document'].every(k => expected[k] === actual[k])
const sourceTab = source => JSON.stringify([source.browser, source.session, source.tab])
function routeOf(value) {
  try {
    const url = new URL(value)
    return ORIGIN_OK.test(url.origin) && !url.username && !url.password ? `${url.origin}${url.pathname}${url.hash}` : null
  } catch { return null }
}
function invalidateClientRequests(ws) {
  for (const [id, request] of pendingCaptures) if (request.ws === ws) pendingCaptures.delete(id)
}
function eligibleClient(ws, pin) {
  const source = ws?.meta?.browserSource
  if (ws?.readyState !== 1 || !source || !sanitizeBrowserSource(pin?.browserSource)) return false
  const current = currentDocuments.get(sourceTab(source))
  return current?.ws === ws && sameSource(current.source, source)
    && sourceTab(source) === sourceTab(pin.browserSource)
    && !!routeOf(pin.url) && routeOf(pin.url) === routeOf(ws.meta.url)
}
function evidenceFor(pin) {
  if (!pin.screenshot || pin.status !== 'resolved') return undefined
  if (pin.screenshotAfter) return { status: 'captured', provenance: pin.afterBrowserSource ? 'source_bound' : 'legacy_unverified' }
  if (!pin.browserSource) return { status: 'pending', reason: 'legacy_unbound', provenance: 'legacy_unverified' }
  const source = sanitizeBrowserSource(pin.browserSource)
  if (!source) return { status: 'pending', reason: 'invalid_source_identity' }
  const current = currentDocuments.get(sourceTab(source))
  if (!current?.ws || current.ws.readyState !== 1) return { status: 'pending', reason: 'source_unavailable' }
  if (!eligibleClient(current.ws, pin)) return { status: 'pending', reason: 'source_route_changed' }
  // Registration proves continuity, not visibility or capture permission. Only
  // the privileged browser preflight can establish those remaining conditions.
  return { status: 'pending', reason: 'awaiting_source_capture' }
}
function registerDocument(ws, hello) {
  invalidateClientRequests(ws)
  const source = sanitizeBrowserSource(hello.browserSource)
  const url = typeof hello.url === 'string' && hello.url.length <= 2000 ? hello.url : ''
  ws.meta = { url, browserSource: null }
  if (typeof hello.active === 'boolean') ws.meta.active = hello.active
  if (!source || !routeOf(url)) return
  const key = sourceTab(source)
  const current = currentDocuments.get(key)
  if (current?.retired.has(source.document)) return // an old in-flight document cannot reclaim this tab
  const retired = current?.retired || new Set()
  if (current) {
    invalidateClientRequests(current.ws)
    if (current.source.document !== source.document) retired.add(current.source.document)
  }
  ws.meta.browserSource = source
  currentDocuments.set(key, { source, ws, retired })
}
function requestPendingEvidence(ws) {
  const source = ws.meta?.browserSource
  if (!source) return
  for (const pin of store.getPins()) {
    if (pin.status !== 'resolved' || !pin.screenshot || pin.screenshotAfter || !eligibleClient(ws, pin)) continue
    // A visibility/focus hello replaces the prior request, allowing a deferred
    // capture to retry without ever leaving two acceptable response tokens.
    // Unrelated resolves must not revoke an in-flight capture on this client.
    if ([...pendingCaptures.values()].some(request => request.id === pin.id && request.ws === ws && request.expiresAt >= Date.now())) continue
    for (const [id, request] of pendingCaptures) if (request.id === pin.id) pendingCaptures.delete(id)
    const requestId = crypto.randomBytes(24).toString('base64url')
    pendingCaptures.set(requestId, { id: pin.id, browserSource: source, ws, expiresAt: Date.now() + 30_000 })
    ws.send(JSON.stringify({ type: 'capture-after-v2', id: pin.id, requestId, browserSource: source }))
  }
}
setInterval(() => {
  const now = Date.now()
  for (const [id, request] of pendingCaptures) if (request.expiresAt < now) pendingCaptures.delete(id)
  for (const [id, request] of completedCaptures) if (request.expiresAt < now) completedCaptures.delete(id)
}, 5_000)
// EADDRINUSE propagates from the http server to the wss too — without a handler
// it kills the MCP-only fallback process (found by the e2e colliding with a live bridge)
wss.on('error', () => { /* logged by the http handler */ })
const broadcast = (obj) => { const msg = JSON.stringify(obj); for (const c of wss.clients) if (c.readyState === 1) c.send(msg) }
// PER-CLIENT snapshot: each tab sees the owner of ITS OWN host (the bridge knows
// the tab's url from its hello). Pins are the full list — the extension filters
// by route; owner/live reflect who owns this tab's localhost.
const snapshotFor = (host) => {
  const owner = ownerForHost(host)
  // diet: every open pin, but only the 40 freshest resolved
  const all = store.getPins()
  const open = all.filter(p => p.status === 'open')
  const done = all.filter(p => p.status !== 'open').slice(-40)
  const sessions = new Map(freshAgents().filter(a => a.session).map(a => [a.session, a]))
  const pinForHost = (pin) => {
    const watcher = sessions.get(pin.owner?.session)
    if (!matchesThread(pin, watcher?.threadKey)) {
      return { ...store.pinForClient(pin), afterEvidence: evidenceFor(pin), ownerUnavailable: true }
    }
    const thread = pin.ownerThreadKey && watcher?.hosts?.includes(host) && hostOf(pin.url) === host ? watcher.thread : null
    return { ...store.pinForClient(pin), afterEvidence: evidenceFor(pin), ...(thread ? { thread } : {}) }
  }
  return { type: 'pins', capabilities: { sourceBoundEvidence: 1, submissionIdempotency: 1 }, agentLive: !!owner, agentLabel: owner?.label || null, agentWake: owner?.wake || null, agents: agentsForClient(host), pins: [...open, ...done].map(pinForHost) }
}
const broadcastSnapshot = () => { for (const c of wss.clients) if (c.readyState === 1) c.send(JSON.stringify(snapshotFor(hostOf(c.meta?.url || '')))) }
const WS_PING = Number(process.env.NUDGE_WS_PING || 30_000)
setInterval(() => {
  for (const c of wss.clients) {
    if (c.isAlive === false) { c.terminate(); continue } // no pong since last ping
    c.isAlive = false
    try { c.ping() } catch { /* dying socket */ }
  }
}, WS_PING)
wss.on('connection', (ws) => {
  // Protocol/transport errors belong to this client. Without this listener an
  // invalid UTF-8 frame raises an unhandled error and kills the shared bridge.
  ws.on('error', error => log('client WebSocket error', error.code || 'transport_error'))
  ws.isAlive = true
  ws.on('pong', () => { ws.isAlive = true })
  ws.on('close', () => {
    invalidateClientRequests(ws)
    const source = ws.meta?.browserSource
    const current = source && currentDocuments.get(sourceTab(source))
    if (current?.ws === ws) { current.ws = null; broadcastSnapshot() }
  })
  ws.send(JSON.stringify(snapshotFor(''))) // preserve the legacy pre-hello snapshot contract
  // once the tab says its url we send a snapshot scoped to THAT host's owner —
  // the ~ms between connect and hello converges, the tab ends on the right owner
  ws.on('message', (m) => {
    try {
      const h = JSON.parse(m)
      if (h.type === 'hello') {
        if (h.role !== 'agent') {
          registerDocument(ws, h)
        }
        ws.send(JSON.stringify(snapshotFor(hostOf(ws.meta?.url || '')))) // agents: default owner
        if (h.role !== 'agent') requestPendingEvidence(ws)
      }
    } catch { /* ignore */ }
  })
})

// store changes drive both surfaces: every change -> fresh pin list to the
// extension; a resolve additionally asks the browser for the after-shot evidence
store.onChange((kind, pin) => {
  if (kind === 'selection') return // picks are hover-frequency; tabs render nothing from it
  pushSnapshot() // keeps lastBroadcastSig fresh too, so roster pushes don't double-fire
  // Source-aware clients receive an opaque, short-lived request individually;
  // snapshots never contain it. Legacy pins retain their old broadcast only.
  if (kind === 'resolved' && pin.screenshot && !pin.screenshotAfter) {
    if (pin.browserSource) {
      for (const client of wss.clients) requestPendingEvidence(client)
    } else broadcast({ type: 'capture-after', pin: store.pinForClient(pin) })
  }
  // WITHDRAWAL — the only push that says "stop working". A deleted pin is simply
  // ABSENT from the snapshot, and absence is not an event: the watcher's scanPins
  // emits for new OPEN pins only, so before this frame existed a discarded nudge
  // reached the agent never (verified 2026-07-29, test/cancel.mjs). Owner rides
  // along so a parallel dev server's agent ignores a withdrawal that isn't its own.
  if (kind === 'deleted' && pin.status === 'open')
    broadcast({ type: 'withdrawn', id: pin.id, label: store.labelOf(pin.id), url: pin.url, owner: pin.owner || null, at: pin.withdrawnAt })
})

// ---------- dev auto-reload: extension files changed -> extension reloads itself ----------
// NUDGE_NO_RELOAD=1 disables the watch: when the bridge runs from a WORKTREE
// while Chrome's unpacked extension points at the canonical path (missing on a
// foreign branch), a reload broadcast would kill the extension until a manual
// re-load — edits in the worktree must not trigger it (2026-07-05).
const EXT_DIR = path.join(HERE, '../extension')
let reloadTimer
try {
  if (process.env.NUDGE_NO_RELOAD) throw new Error('reload watch disabled')
  fs.watch(EXT_DIR, { recursive: true }, (_event, filename) => {
    if (filename && path.basename(filename).startsWith('.')) return // .DS_Store etc.
    clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      log('extension files changed - broadcasting reload')
      broadcast({ type: 'reload' })
    }, 400)
  })
} catch { /* fs.watch unsupported - manual reload then */ }
