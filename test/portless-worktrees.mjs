// Real Git worktrees, real Portless proxy/server registration, project-scoped
// CLI watchers and Chromium extension delivery. Never touches the live proxy.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright'
import { stageBrowserResources } from './browser-joint-coexistence.mjs'

const root = path.resolve(import.meta.dirname, '..')
const tls = process.argv.includes('--tls')
const portless = process.env.NUDGE_PORTLESS_BIN
if (!portless || !fs.existsSync(portless)) throw new Error('Set NUDGE_PORTLESS_BIN to an installed Portless CLI file')
const evidenceRoot = process.env.NUDGE_PORTLESS_EVIDENCE_ROOT ? path.resolve(process.env.NUDGE_PORTLESS_EVIDENCE_ROOT) : os.tmpdir()
fs.mkdirSync(evidenceRoot, { recursive: true })
const out = fs.mkdtempSync(path.join(evidenceRoot, 'nudge-portless-worktrees-'))
const repo = path.join(out, 'repo'), state = path.join(out, 'proxy'), store = path.join(out, 'store')
const children = [], report = { results: [], scope: `Two real Git worktrees and ${tls ? 'HTTPS' : 'HTTP'} Portless with isolated Chromium extension and bridge` }
report.browserLogs = []
let context
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(fn, label, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) { try { const result = await fn(); if (result) return result } catch {} await pause(100) }
  throw new Error('Timeout: ' + label)
}
async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  assert.notEqual(port, 4700); assert.notEqual(port, 1355)
  return port
}
const proxyPort = await freePort(), bridgePort = await freePort()
const env = { ...process.env, PORTLESS_STATE_DIR: state, PORTLESS_PORT: String(proxyPort), PORTLESS_SYNC_HOSTS: '0', NUDGE_STORE: store, NUDGE_PORT: String(bridgePort), NUDGE_NO_RELOAD: '1' }
const base = `http://127.0.0.1:${bridgePort}`
function child(name, file, args, cwd = root, stdin = 'ignore') {
  const processHandle = spawn(process.execPath, [file, ...args], { cwd, env, stdio: [stdin, 'pipe', 'pipe'] })
  const entry = { name, processHandle, output: '' }
  for (const pipe of [processHandle.stdout, processHandle.stderr]) pipe.on('data', data => { entry.output += data.toString() })
  children.push(entry)
  return entry
}
const cli = path.join(root, 'agent/groundworks-nudge.mjs')
const run = (args, cwd = root) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { env, cwd, encoding: 'utf8', timeout: 10000 }))
const identity = () => fetch(base + '/.identity').then(r => r.json())
const pass = name => { report.results.push({ name, verdict: 'passed' }); console.log('PASS', name) }

try {
  fs.mkdirSync(repo)
  const git = args => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git(['init'])
  fs.writeFileSync(path.join(repo, 'fixture.mjs'), `import http from 'node:http'; http.createServer((_,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><h1>Worktree fixture</h1><button id="target">Target</button>')}).listen(Number(process.env.PORT),'127.0.0.1')\n`)
  git(['add', 'fixture.mjs'])
  git(['-c', 'user.name=Nudge Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Fixture'])
  const a = path.join(out, 'task-a'), b = path.join(out, 'task-b')
  git(['worktree', 'add', '-b', 'task-a', a])
  git(['worktree', 'add', '-b', 'task-b', b])
  child('bridge', path.join(root, 'bridge/bridge.mjs'), [])
  await until(async () => (await identity()).store === store, 'isolated bridge')
  child('proxy', portless, ['proxy', 'start', '--foreground', '--port', String(proxyPort), ...(tls ? ['--https'] : ['--no-tls']), '--skip-trust'])
  await until(() => fs.existsSync(path.join(state, 'proxy.port')), 'isolated proxy state')
  const watchA = child('watch-a', cli, ['watch', '--label', 'Worktree A', '--agent-id', 'worktree-a', '--project', a, '--wake', 'pull'], a)
  const watchB = child('watch-b', cli, ['watch', '--label', 'Worktree B', '--agent-id', 'worktree-b', '--project', b, '--wake', 'pull'], b)
  await until(async () => (await identity()).agents.length === 2, 'two opted-in watchers')
  assert((await identity()).agents.every(agent => Array.isArray(agent.hosts) && agent.hosts.length === 0))
  pass('Arming before preview startup leaves both sessions scoped and without foreign claims')
  child('app-a', portless, ['run', '--name', 'app', process.execPath, 'fixture.mjs'], a)
  const previewsA = await until(() => { const p = run(['previews', '--project', a]); return p.previews.length === 1 && p.previews }, 'first worktree preview')
  child('app-b', portless, ['run', '--name', 'app', process.execPath, 'fixture.mjs'], b)
  const previewsB = await until(() => { const p = run(['previews', '--project', b]); return p.previews.length === 1 && p.previews }, 'second worktree preview')
  const urlA = previewsA[0].url, urlB = previewsB[0].url
  assert.equal(new URL(urlA).protocol, tls ? 'https:' : 'http:')
  assert.equal(new URL(urlB).protocol, tls ? 'https:' : 'http:')
  const registered = JSON.parse(fs.readFileSync(path.join(state, 'routes.json'), 'utf8'))
  // Some supervisors record the proxy/wrapper rather than the app listener.
  // Overwrite both route PIDs with the real shared proxy, forcing listener proof.
  const proxyPid = children.find(entry => entry.name === 'proxy').processHandle.pid
  fs.writeFileSync(path.join(state, 'routes.json'), JSON.stringify([
    ...registered.map(route => ({ ...route, pid: proxyPid })),
    { hostname: 'stopped.app.localhost', port: await freePort(), pid: process.pid },
  ]))
  for (const [project, host] of [[a, new URL(urlA).host], [b, new URL(urlB).host]]) {
    const discovered = run(['previews', '--project', project]).previews
    assert.deepEqual(discovered.map(p => p.host), [host])
    assert.notEqual(discovered[0].pid, proxyPid)
  }
  pass('Listener ownership survives shared proxy route PIDs and excludes the sibling worktree')
  assert.notEqual(new URL(urlA).hostname, new URL(urlB).hostname)
  assert.equal(new URL(urlA).port, new URL(urlB).port)
  assert.notEqual(previewsA[0].serverPort, previewsB[0].serverPort)
  await until(async () => { const agents = (await identity()).agents; return agents.find(a => a.session === 'worktree-a')?.hosts.includes(new URL(urlA).host) && agents.find(a => a.session === 'worktree-b')?.hosts.includes(new URL(urlB).host) }, 'automatic host claims after startup')
  pass('New real worktree URLs share the proxy port and retain distinct internal server ports and owners')
  const fromMain = child('main-cwd-watch-a', cli, ['watch', '--label', 'From main', '--agent-id', 'main-cwd-a', '--project', a, '--wake', 'pull'], repo)
  const scoped = await until(async () => (await identity()).agents.find(agent => agent.session === 'main-cwd-a' && agent.hosts?.includes(new URL(urlA).host)), 'watcher started in the main checkout')
  assert.equal(scoped.project, 'task-a')
  assert.equal(scoped.branch, 'task-a')
  const fromMainEnded = once(fromMain.processHandle, 'exit')
  fromMain.processHandle.kill('SIGTERM'); await fromMainEnded
  pass('A watcher started in the main checkout names the worktree and branch it serves')
  const legacy = child('legacy-watch-a', cli, ['watch', '--label', 'Legacy Worktree A', '--agent-id', 'legacy-a', '--wake', 'pull'], a)
  await until(async () => (await identity()).agents.find(agent => agent.session === 'legacy-a')?.hosts?.includes(new URL(urlA).host), 'older watcher process-backed binding')
  pass('An older opted-in watcher binds through its verified process cwd without replacing its wake channel')
  const ended = once(legacy.processHandle, 'exit')
  legacy.processHandle.kill('SIGTERM'); await ended
  await until(async () => (await fetch(base + '/.identity?host=' + encodeURIComponent(new URL(urlA).host)).then(r => r.json())).agentLabel === 'Worktree A', 'original project owner after legacy watcher exit')
  const orphan = await fetch(base + '/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Unclaimed host test', url: `http://unclaimed.app.localhost:${proxyPort}/`, target: { selector: '#target' } }) }).then(r => r.json())
  assert(orphan.id)
  assert.equal(run(['context', '--agent-id', 'worktree-a', '--url', `http://unclaimed.app.localhost:${proxyPort}`]).open.length, 0)
  assert.equal(run(['context', '--agent-id', 'worktree-b', '--url', `http://unclaimed.app.localhost:${proxyPort}`]).open.length, 0)
  pass('Unclaimed named hosts are not adopted by project-scoped sessions')

  const resource = `artifacts/safari/portless-${proxyPort}`
  report.resources = stageBrowserResources({ out: path.join(root, resource), port: bridgePort, family: 'chromium' })
  context = await chromium.launchPersistentContext('', { headless: !process.argv.includes('--visible'), ignoreHTTPSErrors: tls, channel: 'chromium', args: [`--disable-extensions-except=${path.join(root, resource)}`, `--load-extension=${path.join(root, resource)}`] })
  const pageA = await context.newPage(), pageB = await context.newPage()
  for (const [page, url, name] of [[pageA, urlA, 'Worktree A'], [pageB, urlB, 'Worktree B']]) {
    page.on('console', message => report.browserLogs.push({ name, type: message.type(), text: message.text() }))
    page.on('pageerror', error => report.browserLogs.push({ name, type: 'pageerror', text: error.message }))
    await page.goto(url)
    await page.locator('.pill .status.ok').waitFor({ timeout: 15000 })
    await until(async () => (await page.locator('.pill .who').innerText()).includes(name), 'correct visible toolbar owner')
  }
  for (const [url, session] of [[urlA, 'worktree-a'], [urlB, 'worktree-b']]) {
    const readiness = run(['status', '--check', '--browser', 'chrome', '--agent-id', session, '--url', url])
    assert.equal(readiness.checks.browser.state, 'connected')
    assert.equal(readiness.checks.session.state, 'connected')
  }
  pass('URL-scoped status --check observes the real connected browser and project owner')
  const explicit = child('explicit-url-watch', cli, ['watch', '--label', 'Explicit URL', '--agent-id', 'explicit-url', '--url', urlA, '--wake', 'pull'], a)
  await until(async () => (await identity()).agents.find(agent => agent.session === 'explicit-url')?.hosts?.includes(new URL(urlA).host), 'explicit URL watcher')
  const explicitEnded = once(explicit.processHandle, 'exit')
  explicit.processHandle.kill('SIGTERM'); await explicitEnded
  await until(async () => (await fetch(base + '/.identity?host=' + encodeURIComponent(new URL(urlA).host)).then(r => r.json())).agentLabel === 'Worktree A', 'project owner after explicit URL watcher exit')
  pass('watch --url accepts the public preview URL and releases its claim on exit')
  const live = await identity()
  for (const [url, session] of [[urlA, 'worktree-a'], [urlB, 'worktree-b']]) {
    const route = live.routes.find(route => route.host === new URL(url).host)
    assert.equal(route.owner.session, session); assert.equal(route.via, 'worktree'); assert.equal(route.viaFallback, false)
  }
  pass('Fresh browser tabs show the correct connected toolbar without manual session selection')
  for (const [page, text] of [[pageA, 'Worktree A test'], [pageB, 'Worktree B test']]) {
    await page.bringToFront()
    await page.locator('.btn-pick').click()
    await page.locator('#target').click()
    await page.locator('.composer textarea').fill(text)
    await page.locator('.composer .send').click()
    await page.locator('.composer').waitFor({ state: 'hidden' })
  }
  await until(() => watchA.output.includes('Worktree A test') && watchB.output.includes('Worktree B test'), 'watcher delivery')
  assert(!watchA.output.includes('Worktree B test')); assert(!watchB.output.includes('Worktree A test'))
  assert.equal(run(['context', '--agent-id', 'worktree-a', '--url', urlA]).open.length, 1)
  assert.equal(run(['context', '--agent-id', 'worktree-a', '--url', urlB]).open.length, 0)
  assert.equal(run(['context', '--agent-id', 'worktree-b', '--url', urlB]).open.length, 1)
  const hook = session => execFileSync(process.execPath, [path.join(root, 'agent/nudge-context.mjs')], {
    env: { ...env, NUDGE_AGENT_ID: session, CODEX_THREAD_ID: session }, input: JSON.stringify({ prompt: 'Continue with the current mark' }), encoding: 'utf8', timeout: 10000,
  })
  const hookA = hook('worktree-a'), hookB = hook('worktree-b')
  assert(!hookA.includes('Worktree B test')); assert(!hookA.includes(urlB))
  assert(hookB.includes('Worktree B test'))
  pass('Real browser submissions reach only their own project watcher; URL-scoped CLI excludes the sibling')
  pass('Native context hooks exclude the other worktree selection and prompts on the same proxy port')
  await pageA.reload()
  await pageA.locator('.pill .status.ok').waitFor()
  await until(async () => (await pageA.locator('.pill .who').innerText()).includes('Worktree A'), 'owner after reload')
  await pageA.screenshot({ path: path.join(out, 'worktree-a.png') })
  await pageB.screenshot({ path: path.join(out, 'worktree-b.png') })
  pass('Reload retains the worktree owner and visible connected toolbar')
  async function acp(runtime, project, label) {
    const fixture = path.join(root, 'test/fixtures/acp-agent.mjs')
    const entry = child(label, cli, ['acp', runtime, '--', process.execPath, fixture, cli, label, project], project, 'pipe')
    const messages = []
    createInterface({ input: entry.processHandle.stdout }).on('line', line => messages.push(JSON.parse(line)))
    const rpc = (id, method, params) => {
      entry.processHandle.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      return until(() => messages.find(message => message.id === id)?.result, `${label} ${method}`)
    }
    await rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
    const { sessionId } = await rpc(2, 'session/new', { cwd: project, mcpServers: [] })
    const sibling = await rpc(3, 'session/new', { cwd: project, mcpServers: [] })
    await rpc(4, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Start sandbox' }] })
    return { entry, sessionId, sibling: sibling.sessionId, messages }
  }
  const peers = [await acp('claude-code', a, 'ACP A'), await acp('codex', b, 'ACP B')]
  for (const [page, url, label] of [[pageA, urlA, 'ACP A'], [pageB, urlB, 'ACP B']]) {
    const host = new URL(url).host
    await until(async () => {
      const route = (await identity()).routes.find(route => route.host === host)
      return route?.via === 'worktree' && route.owner.label === label && route.owner.wake === 'push'
    }, `ACP watcher owns ${label}`)
    await until(async () => (await page.locator('.pill .who').innerText()).includes(label), 'ACP browser label')
  }

  for (const [i, page, url] of [[0, pageA, urlA], [1, pageB, urlB]]) {
    await page.bringToFront()
    await page.locator('.btn-pick').click()
    await page.locator('#target').click()
    const comment = `ACP comment ${i}`
    await page.locator('.composer textarea').fill(comment)
    await page.locator('.composer .send').click()
    await page.locator('.composer').waitFor({ state: 'hidden' })
    const [mine, other] = [peers[i], peers[1 - i]]
    const first = await until(async () => {
      const pin = JSON.parse(fs.readFileSync(path.join(store, 'store.json'), 'utf8')).pins.find(p => p.text === comment)
      return pin && mine.entry.output.includes(pin.id + '.') && pin
    }, 'idle ACP thread woke for its comment')
    const agent = (await identity()).agents.find(a => a.session === first.owner.session)
    assert.equal(agent.wake, 'push')
    process.kill(agent.pid, 'SIGTERM')
    await until(async () => {
      const replacement = (await identity()).agents.find(a => a.session === agent.session)
      return replacement && replacement.pid !== agent.pid
    }, 'launcher restarted its opted-in watcher')
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', `<section data-nudge-scope>
        <span data-nudge-unit="sandbox-variant" data-nudge-unit-id="sbx:fixture/a"
          data-nudge-unit-label="A" data-nudge-unit-selected>A</span>
        <button id="choose-acp" data-nudge-send="round">Choose A</button>
      </section>`)
    })
    await page.locator('#choose-acp').click()
    const pins = await until(async () => {
      const { pins: all } = JSON.parse(fs.readFileSync(path.join(store, 'store.json'), 'utf8'))
      const current = [all.find(p => p.text === comment), all.find(p => new URL(p.url).origin === new URL(url).origin && p.intent?.id === 'round')]
      return current.every(Boolean) && current
    }, 'real browser comment and variant persisted')
    for (const pin of pins) {
      await until(() => mine.entry.output.includes(pin.id + '.'), `ACP wake for ${pin.id}`)
      assert.equal(mine.entry.output.split(pin.id + '.').length - 1, 1)
      assert(!other.entry.output.includes(pin.id + '.'), 'sibling did not wake')
    }
    const updates = () => mine.messages.filter(m => m.method === 'session/update' && m.params.sessionId === mine.sessionId).length
    await until(() => updates() >= 3, 'ACP client update after each wake')
    assert.equal(updates(), 3,
      'the client observed one startup and two autonomous turns in the original thread')
    assert(!mine.messages.some(m => m.params?.sessionId === mine.sibling), 'other ACP thread stayed idle')
    assert(!mine.messages.some(m => String(m.id).startsWith('groundworks-nudge:')), 'only client RPC responses cross back')
  }
  pass('Real browser comments and declared choices wake only the original idle ACP thread in both launcher modes')

  report.previews = [{ url: urlA, serverPort: previewsA[0].serverPort }, { url: urlB, serverPort: previewsB[0].serverPort }]
} catch (error) {
  if (context) for (const [index, page] of context.pages().entries()) {
    await page.screenshot({ path: path.join(out, `failure-${index}.png`) }).catch(() => {})
    report.results.push({ diagnostic: await page.locator('.feed').innerText({ timeout: 1000 }).catch(() => ''), composer: await page.locator('.composer').innerText({ timeout: 1000 }).catch(() => '') })
  }
  report.identity = await identity().catch(() => null)
  report.results.push({ verdict: 'failed', error: String(error) }); process.exitCode = 1
  console.error(error)
} finally {
  await context?.close()
  for (const entry of [...children].reverse()) {
    const processHandle = entry.processHandle
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      const exited = once(processHandle, 'exit')
      processHandle.kill('SIGTERM')
      await Promise.race([exited, pause(5000)])
      if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill('SIGKILL')
    }
    fs.writeFileSync(path.join(out, entry.name + '.log'), entry.output)
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Evidence:', out)
}
