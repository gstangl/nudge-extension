import { expect, it, vi } from 'vitest'
import { readThread, threadStatus } from '../../agent/t3-status.mjs'

const id = '123e4567-e89b-12d3-a456-426614174000'
const other = '123e4567-e89b-12d3-a456-426614174001'
const link = 'https://app.t3.codes/threads/' + other + '/' + id
const thread = { threadId: id, link, status: 'running', pendingRequestCount: 0, title: 'Private' }

it('requests zero messages and exports only the matching thread and its current activity', async () => {
  const run = vi.fn(async () => JSON.stringify({ thread, messages: ['private'] }))
  expect(await readThread(id, run)).toEqual({ href: link, state: 'running' })
  expect(run).toHaveBeenCalledWith(['thread', 'show', id, '--messages', '0', '--json'])
  for (const [changes, state] of [[{ pendingRequestCount: 1 }, 'input'], [{ status: 'waiting' }, 'waiting'],
    [{ status: 'completed' }, 'idle'], [{ status: 'failed' }, 'failed']]) {
    expect(await readThread(id, async () => JSON.stringify({ thread: { ...thread, ...changes } }))).toEqual({ href: link, state })
  }
})

it('keeps status optional on other surfaces, lookup failure and ambiguous or unexpected links', async () => {
  const run = vi.fn()
  for (const value of [undefined, '', '--help']) expect(await readThread(value, run)).toBeNull()
  expect(run).not.toHaveBeenCalled()
  expect(await readThread(id, async () => { throw Error('unavailable') })).toBeNull()
  for (const changes of [{ threadId: other }, { archived: true }, { link: link + '?extra' }, { link: link.replace('app.', 'untrusted.') }]) {
    expect(await readThread(id, async () => JSON.stringify({ thread: { ...thread, ...changes } }))).toBeNull()
  }
  expect(threadStatus({ href: 'javascript:alert(1)', state: 'input' })).toBeNull()
  expect(threadStatus({ href: link, state: 'unknown' })).toBeNull()
})
