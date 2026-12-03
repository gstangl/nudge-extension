import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { bridgeIdentity, ensureBridge } from '../bridge/lifecycle.mjs'
import { resolveStoreDir } from './runtime.mjs'

const cli = fileURLToPath(new URL('./groundworks-nudge.mjs', import.meta.url))
const wakeMethods = new Set(['new', 'amended', 'withdrawn'])
const pinId = /^(?:nudge|pin)_\d+$/
const write = (stream, msg) => stream.write(JSON.stringify(msg) + '\n')
const read = (stream, fn) => createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
  try { fn(JSON.parse(line)) } catch (error) { console.error('[nudge-acp]', error.message) }
})

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function requestAcp(action, fields = {}) {
  const directory = process.env.NUDGE_ACP_DIR
  const token = process.env.NUDGE_ACP_TOKEN
  if (!directory || !token) throw new Error('This agent was not launched through groundworks-nudge acp.')
  const id = randomUUID()
  const request = path.join(directory, `${id}.arm`)
  const answer = path.join(directory, `${id}.answer`)
  const draft = request + '.tmp'
  await fs.writeFile(draft, JSON.stringify({ ...fields, action, token }), { flag: 'wx', mode: 0o600 })
  await fs.rename(draft, request)
  const deadline = Date.now() + 7000
  try {
    while (Date.now() < deadline) {
      let text
      try { text = await fs.readFile(answer, 'utf8') }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (text) {
        const result = JSON.parse(text)
        if (result.error) {
          const error = new Error(result.error)
          if (result.code) error.code = result.code
          throw error
        }
        return result
      }
      await pause(100)
    }
    throw new Error('The ACP launcher did not acknowledge Nudge arming.')
  } finally {
    await Promise.all([request, answer].map(file => fs.rm(file, { force: true })))
  }
}

export async function armAcp({ project, label }) {
  return requestAcp('arm', { project: await fs.realpath(project), label })
}

export function acpBridge(action) {
  return requestAcp(action)
}

export async function proxyAcp(runtime, command, args) {
  if (!['claude-code', 'codex'].includes(runtime) || !command) {
    throw new Error('Usage: groundworks-nudge acp <claude-code|codex> -- <agent executable> [args...]')
  }
  // The tool process can use its private temporary directory even in a
  // workspace sandbox that denies network and Unix socket access.
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'groundworks-nudge-acp-'))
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

  const port = Number(process.env.NUDGE_PORT || 4700)
  const startBridge = () => ensureBridge({
    port, store: resolveStoreDir(),
    bridge: fileURLToPath(new URL('../bridge/bridge.mjs', import.meta.url)),
  })

  async function handleRequest(body) {
    if (protocol !== 1) throw new Error('This Nudge launcher supports ACP protocol version 1.')
    const { project, label, action, token: supplied } = body
    if (supplied !== token) throw new Error('The Nudge control channel is local to the launched agent.')
    if (action === 'status') return bridgeIdentity({ port })
    if (action === 'ensure') {
      const result = await startBridge()
      return { state: result.state, bridge: result.identity }
    }
    if (action !== 'arm') throw new Error('Unknown Nudge ACP action.')
    if (typeof project !== 'string' || !path.isAbsolute(project) || typeof label !== 'string' || !label.trim()) {
      throw new Error('Arming requires a worktree and a session label.')
    }
    const active = [...sessions.values()].filter(state => !state.closed && (state.user.size || state.injected))
    if (active.length !== 1) throw new Error('Cannot identify one active ACP session. Keep other turns in this launcher idle while arming.')
    const [state] = active
    const realProject = await fs.realpath(project)
    await startBridge()
    if (state.closed || closing || !(state.user.size || state.injected)) throw new Error('ACP session stopped before arming.')
    if (state.project !== realProject || state.label !== label || !state.watcher) {
      stopWatcher(state)
      if (state.project !== realProject) state.events.length = 0
      state.project = realProject
      state.label = label
      startWatcher(state)
    }
    return { state: 'arming', agentId: state.agentId, wake: 'push' }
  }

  let processing = false
  async function processRequests() {
    if (processing || closing) return
    processing = true
    try {
      for (const name of await fs.readdir(directory)) {
        const requestId = name.match(/^([0-9a-f-]{36})\.arm$/)?.[1]
        if (!requestId || closing) continue
        const request = path.join(directory, name)
        let result
        try {
          const info = await fs.lstat(request)
          if (!info.isFile() || info.size > 8192) throw new Error('Invalid ACP arming request.')
          const text = await fs.readFile(request, 'utf8')
          if (text.length > 8192) throw new Error('ACP arming request is too large.')
          result = await handleRequest(JSON.parse(text))
        } catch (error) { result = { error: error.message, code: error.code ?? error.cause?.code } }
        if (closing) return
        const answer = path.join(directory, `${requestId}.answer`)
        await fs.rm(request, { force: true })
        await fs.writeFile(answer + '.tmp', JSON.stringify(result), { mode: 0o600 })
        await fs.rename(answer + '.tmp', answer)
      }
    } catch (error) {
      if (!closing) console.error('[nudge-acp] arming:', error.message)
    } finally { processing = false }
  }
  const arming = setInterval(processRequests, 100)
  arming.unref()

  const close = async () => {
    if (closing) return
    closing = true
    for (const state of sessions.values()) stopWatcher(state)
    clearInterval(arming)
    clientInput?.close()
    process.stdin.pause()
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    await fs.rm(directory, { recursive: true, force: true })
  }

  try {
    child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: {
      ...process.env, NUDGE_ACP_DIR: directory, NUDGE_ACP_TOKEN: token,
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
