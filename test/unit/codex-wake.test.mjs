import { describe, expect, it } from 'vitest'
import { canQueue, codexThread, createCodexWake } from '../../agent/codex-wake.mjs'
import { wakeText } from '../../agent/runtime.mjs'

const thread = '123e4567-e89b-12d3-a456-426614174000'

describe('Codex turn-start adapter', () => {
  it('names a thread only inside a Codex session', () => {
    expect(codexThread({ CODEX_THREAD_ID: thread })).toBe(thread)
    expect(codexThread({ CODEX_THREAD_ID: '--help' })).toBeNull()
    expect(codexThread({ CLAUDE_CODE_SESSION_ID: thread })).toBeNull()
  })

  it('claims a queue only when the installed Codex has one', async () => {
    expect(await canQueue(async () => 'Usage: codex queue --thread <THREAD> --message <TEXT>')).toBe(true)
    expect(await canQueue(async () => 'Usage: codex [OPTIONS] [PROMPT]')).toBe(false)
    expect(await canQueue(async () => { throw new Error('ENOENT') })).toBe(false)
  })

  it('hands messages over in order, one at a time', async () => {
    const calls = []
    let running = 0
    const wake = createCodexWake({ thread, run: async args => {
      expect(++running).toBe(1)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--; calls.push(args)
    } })
    await Promise.all([wake('first'), wake('second')])
    expect(calls).toEqual(['first', 'second'].map(text => ['queue', '--thread', thread, '--message', text]))
  })

  it('retries, then reports the lost wake, and recovers with the next message', async () => {
    const states = []
    let failures = 3, attempts = 0
    const wake = createCodexWake({ thread, retryMs: [1, 1], onState: ok => states.push(ok),
      run: async () => { attempts++; if (failures-- > 0) throw new Error('daemon unavailable') } })
    expect(await wake('lost')).toBe(false)
    expect(attempts).toBe(3)
    expect(await wake('next')).toBe(true)
    expect(states).toEqual([false, true])
  })

  it('tells the session the id and the worktree, not the page content', () => {
    expect(wakeText({ kind: 'new', id: 'nudge_7', project: '/work/tree' })).toMatch(/nudge_7\. Read it with groundworks-nudge show nudge_7 .*"\/work\/tree"/)
    expect(wakeText({ kind: 'withdrawn', id: 'nudge_7' })).toMatch(/withdrew nudge_7\. Stop/)
  })
})
