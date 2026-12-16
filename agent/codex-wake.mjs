// Codex turn-start adapter. A Codex session cannot be woken by a watcher's
// output, but `codex queue` puts a message into an existing session's own queue,
// and an idle session starts a turn from it. A busy one takes it after its turn.
import { execFile } from 'node:child_process'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RETRY_MS = [2000, 10_000]

/** The thread that started this process, or null outside a Codex session. */
export const codexThread = (env = process.env) => UUID.test(env.CODEX_THREAD_ID || '') ? env.CODEX_THREAD_ID : null

const runCodex = args => new Promise((resolve, reject) => {
  execFile(process.env.NUDGE_CODEX_BIN || 'codex', args, { timeout: 60_000, maxBuffer: 256_000 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim().slice(0, 300)))
    else resolve(stdout)
  })
})

/** True only when this machine's Codex can queue into a named session. */
export async function canQueue(run = runCodex) {
  try { return /--thread\b/.test(await run(['queue', '--help'])) } catch { return false }
}

/**
 * Delivers messages to one thread, in order. `onState(false)` reports a message
 * that could not be handed over after its retries, `onState(true)` the next one
 * that could: the roster must not go on promising a wake that does not happen.
 */
export function createCodexWake({ thread, run = runCodex, retryMs = RETRY_MS, onState = () => {} }) {
  let tail = Promise.resolve()
  const deliver = async message => {
    for (let attempt = 0; ; attempt++) {
      try { await run(['queue', '--thread', thread, '--message', message]); onState(true); return true }
      catch (error) {
        if (attempt >= retryMs.length) { onState(false, error); return false }
        await new Promise(resolve => setTimeout(resolve, retryMs[attempt]))
      }
    }
  }
  return message => (tail = tail.then(() => deliver(message)))
}
