import { spawn } from 'node:child_process'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('./groundworks-nudge.mjs', import.meta.url))
const wakeMethods = new Set(['new', 'amended', 'withdrawn'])
const pinId = /^(?:nudge|pin)_\d+$/
const write = (stream, msg) => stream.write(JSON.stringify(msg) + '\n')
const read = (stream, fn) => createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
  try { fn(JSON.parse(line)) } catch (error) { console.error('[nudge-acp]', error.message) }
})

function matchesSecret(header, token) {
  const submitted = Buffer.from(header || '')
  const expected = Buffer.from(`Bearer ${token}`)
  return submitted.length === expected.length && timingSafeEqual(submitted, expected)
}

export async function armAcp({ project, label }) {
  const socketPath = process.env.NUDGE_ACP_SOCKET
  const token = process.env.NUDGE_ACP_TOKEN
  if (!socketPath || !token) throw new Error('This agent was not launched through groundworks-nudge acp.')
  const body = JSON.stringify({ project: await fs.realpath(project), label })
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: '/arm', method: 'POST', signal: AbortSignal.timeout(6000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { raw += chunk })
      res.on('end', () => {
        try {
          const result = JSON.parse(raw)
          if (res.statusCode !== 200) throw new Error(result.error)
          resolve(result)
        } catch (error) { reject(error) }
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(body)
  })
}

export async function proxyAcp(runtime, command, args) {
  if (!['claude-code', 'codex'].includes(runtime) || !command) {
    throw new Error('Usage: groundworks-nudge acp <claude-code|codex> -- <agent executable> [args...]')
  }
  // Keep the socket path short for macOS. The containing directory is private.
  const directory = await fs.mkdtemp('/tmp/groundworks-nudge-acp-')
  const socketPath = path.join(directory, 'arm.sock')
  const token = randomUUID()
  const sessions = new Map()
  const requests = new Map()
  let child
  let clientInput
  let protocol
  let initializeId
  let closing = false

  const stateFor = id => {
    if (!sessions.has(id)) sessions.set(id, { id, user: new Set(), pendingPrompts: [], events: [], agentId: `acp-${randomUUID()}` })
    return sessions.get(id)
  }
  const realPrompt = (state, message) => {
    state.user.add(message.id)
    requests.set(message.id, { state, injected: false })
    write(child.stdin, message)
  }
  const drain = state => {
    if (closing || state.injected || state.user.size || state.closed) return
    if (state.pendingPrompts.length) {
      realPrompt(state, state.pendingPrompts.shift())
      return
    }
    const event = state.events.shift()
    if (!event) return
    const id = `groundworks-nudge:${randomUUID()}`
    state.injected = id
    requests.set(id, { state, injected: true })
    const text = event.kind === 'withdrawn'
      ? `Groundworks Nudge: I withdrew ${event.id}. Stop work on it and follow the Nudge withdrawal instructions.`
      : `Groundworks Nudge: I sent a ${event.kind === 'amended' ? 'follow-up for' : 'browser instruction as'} ${event.id}. Read it with groundworks-nudge show ${event.id} and follow the Nudge and project instructions. Its owning worktree is ${JSON.stringify(state.project)}.`
    write(child.stdin, { jsonrpc: '2.0', id, method: 'session/prompt',
      params: { sessionId: state.id, prompt: [{ type: 'text', text }] } })
  }

  const stopWatcher = state => {
    const watcher = state.watcher
    state.watcher = null
    if (watcher && watcher.exitCode === null && watcher.signalCode === null) watcher.kill()
  }
  const startWatcher = state => {
    const watcher = spawn(process.execPath, [cli, 'watch', '--label', state.label, '--project', state.project,
      '--agent-id', state.agentId, '--runtime', runtime, '--surface', 'ACP', '--wake', 'push'], {
      cwd: state.project, env: { ...process.env, NUDGE_WATCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'],
    })
    state.watcher = watcher
    read(watcher.stdout, event => {
      if (state.watcher !== watcher || !wakeMethods.has(event.kind) || !pinId.test(event.id)) return
      state.events.push({ kind: event.kind, id: event.id })
      drain(state)
    })
    watcher.on('error', error => console.error('[nudge-acp] watcher:', error.message))
    watcher.on('close', () => {
      if (state.watcher !== watcher || closing || state.closed) return
      state.watcher = null
      setTimeout(() => {
        if (!state.watcher && !closing && !state.closed) startWatcher(state)
      }, 2000).unref()
    })
  }

  const server = http.createServer(async (req, res) => {
    const respond = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.method !== 'POST' || req.url !== '/arm' || !matchesSecret(req.headers.authorization, token)) {
      req.resume()
      respond(403, { error: 'ACP arming is local to the launched agent.' })
      return
    }
    try {
      if (protocol !== 1) throw new Error('This Nudge launcher supports ACP protocol version 1.')
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 8192) throw new Error('Nudge arming request is too large.')
      }
      const { project, label } = JSON.parse(body)
      if (typeof project !== 'string' || !path.isAbsolute(project) || typeof label !== 'string' || !label.trim()) {
        throw new Error('Arming requires a worktree and a session label.')
      }
      const active = [...sessions.values()].filter(state => !state.closed && (state.user.size || state.injected))
      if (active.length !== 1) throw new Error('Cannot identify one active ACP session. Keep other turns in this launcher idle while arming.')
      const [state] = active
      const realProject = await fs.realpath(project)
      if (state.closed || !(state.user.size || state.injected)) throw new Error('ACP session stopped before arming.')
      if (state.project !== realProject || state.label !== label || !state.watcher) {
        stopWatcher(state)
        if (state.project !== realProject) state.events.length = 0
        state.project = realProject
        state.label = label
        startWatcher(state)
      }
      respond(200, { state: 'arming', agentId: state.agentId, wake: 'push' })
    } catch (error) { respond(409, { error: error.message }) }
  })
  server.requestTimeout = 5000

  const close = async () => {
    if (closing) return
    closing = true
    for (const state of sessions.values()) stopWatcher(state)
    server.close()
    clientInput?.close()
    process.stdin.pause()
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    await fs.rm(directory, { recursive: true, force: true })
  }

  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve) })
    child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: {
      ...process.env, NUDGE_ACP_SOCKET: socketPath, NUDGE_ACP_TOKEN: token,
    } })
    child.stdin.on('error', () => void close())
    process.stdout.on('error', () => void close())
    clientInput = read(process.stdin, message => {
      const sessionId = message.params?.sessionId
      if (message.method === 'initialize') initializeId = message.id
      if (message.method === 'session/prompt' && typeof sessionId === 'string') {
        const state = stateFor(sessionId)
        if (state.injected || state.pendingPrompts.length) state.pendingPrompts.push(message)
        else realPrompt(state, message)
        return
      }
      const state = sessions.get(sessionId)
      if (state && (message.method === 'session/close' || message.method === 'session/cancel')) {
        for (const pending of state.pendingPrompts.splice(0)) {
          write(process.stdout, { jsonrpc: '2.0', id: pending.id, result: { stopReason: 'cancelled' } })
        }
        if (message.method === 'session/close') {
          state.closed = true
          state.events.length = 0
          stopWatcher(state)
          sessions.delete(sessionId)
        }
      }
      write(child.stdin, message)
    }).once('close', () => void close())
    read(child.stdout, message => {
      if (!message.method && initializeId !== undefined && message.id === initializeId) {
        protocol = message.result?.protocolVersion
        initializeId = undefined
      }
      const request = !message.method ? requests.get(message.id) : null
      if (!request?.injected) write(process.stdout, message)
      if (!request) return
      requests.delete(message.id)
      if (request.injected) {
        request.state.injected = null
        if (message.error) console.error('[nudge-acp] wake rejected; the browser instruction remains in Nudge:', message.error.message)
      } else request.state.user.delete(message.id)
      drain(request.state)
    })
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void close())
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    if (!closing) process.exitCode = code ?? 1
  } finally { await close() }
}
