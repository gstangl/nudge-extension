// A protocol peer for the transport test. It never calls a model.
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const [cli, label, worktree] = process.argv.slice(2)
const exec = promisify(execFile)
const respond = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
const sessions = new Set()

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') respond(id, { protocolVersion: 1, agentCapabilities: {} })
  if (method === 'session/new') {
    const sessionId = `fixture-${sessions.size + 1}`
    sessions.add(sessionId)
    respond(id, { sessionId })
  }
  if (method !== 'session/prompt') return
  const { sessionId, prompt } = params
  if (!sessions.has(sessionId)) throw new Error('Prompt reached an unknown fixture session')
  if (prompt[0].text === 'Start sandbox') {
    const { stdout } = await exec(process.execPath, [cli, 'acp-arm', '--label', label, '--project', worktree])
    console.error(`armed ${JSON.parse(stdout).agentId}`)
  } else console.error(`received ${sessionId} ${prompt[0].text}`)
  console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
    sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixture received the prompt' } },
  } }))
  respond(id, { stopReason: 'end_turn' })
})
