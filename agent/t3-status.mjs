import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
const threadId = new RegExp('^' + uuid + '$', 'i')
const address = new RegExp('^https://app\\.t3\\.codes/threads/' + uuid + '/(' + uuid + ')$', 'i')
const states = new Set(['input', 'waiting', 'running', 'queued', 'idle', 'failed', 'interrupted'])

// Bind the original thread even before the first status lookup returns.
// The store needs only an equality check, never a launch URL or activity.
export function threadKey(id) {
  return typeof id === 'string' && threadId.test(id) ? createHash('sha256').update(id.toLowerCase()).digest('hex') : null
}

// A thread-specific order cannot move to another thread that reuses the
// agent ID. Unbound orders retain the original session-only semantics.
export function matchesThread(pin, key) {
  return !pin?.ownerThreadKey || pin.ownerThreadKey === key
}

// Keep the heartbeat payload bounded even if another sender supplies it.
export function threadStatus(value) {
  if (!states.has(value?.state) || typeof value.href !== 'string' || !address.test(value.href)) return null
  return { href: value.href, state: value.state }
}

const execute = promisify(execFile)
const runT3 = async args => (await execute('t3', args, { timeout: 3000, maxBuffer: 65536 })).stdout

// Only this watcher's inherited T3 thread. Never search by title, branch or runtime session.
export async function readThread(id, run = runT3) {
  if (!threadId.test(id)) return null
  try {
    const { thread } = JSON.parse(await run(['thread', 'show', id, '--messages', '0', '--json']))
    if (thread?.threadId !== id || thread.archived || address.exec(thread.link)?.[1] !== id) return null
    const state = thread.pendingRequestCount > 0 ? 'input'
      : thread.status === 'completed' ? 'idle'
      : ['preparing', 'starting'].includes(thread.status) ? 'queued'
      : thread.status
    return threadStatus({ href: thread.link, state })
  } catch { return null } // Optional. A missing CLI or failed lookup must never delay a wake.
}
