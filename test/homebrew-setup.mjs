// The Homebrew package end to end, without Homebrew: a staged package stands in
// for a Cellar folder, with the two changes Homebrew makes:
// LICENSE moves out of it and scripts start with Homebrew's own Node. Own HOME, store and side port 4825; no browser.
// Proves: setup moves the package to one stable folder, registers Chrome's host
// for exactly that folder and runs the bridge from it; a newer package is
// announced, then activated in place without leftovers; foreign folders and
// foreign listeners are left alone.
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { stageRuntime } from '../scripts/package-runtime.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = 4825
const artifacts = path.join(ROOT, 'artifacts/safari')
fs.mkdirSync(artifacts, { recursive: true })
const staging = fs.mkdtempSync(path.join(artifacts, 'homebrew-setup-'))
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-homebrew-')))
const env = { ...process.env, HOME: home, NUDGE_PORT: String(PORT), NUDGE_STORE: '', NUDGE_NO_RELOAD: '1' }
const live = path.join(home, '.local/share/groundworks-nudge')
const fail = message => { throw new Error(message) }
const pass = message => console.log(`PASS ${message}`)
const run = (root, ...args) => spawnSync(process.execPath, [path.join(root, 'agent/homebrew.mjs'), ...args], { env, encoding: 'utf8', timeout: 60_000 })
const listener = () => { try { return Number(execFileSync('lsof', ['-tnP', `-iTCP:${PORT}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim()) } catch { return null } }
const commandOf = pid => execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim()
const sha = value => crypto.createHash('sha256').update(value).digest('hex')

// A later release: the same package with one changed, one new and one dropped file.
function newer(from, to) {
  fs.cpSync(path.dirname(from), path.dirname(to), { recursive: true })
  const manifest = path.join(to, 'extension/manifest.json')
  fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace(/"version_name": "[^"]+"/, '"version_name": "9.9.9"'))
  fs.writeFileSync(path.join(to, 'agent/added.mjs'), '// added\n')
  fs.rmSync(path.join(to, 'bridge/demo.html'))
  const list = path.join(to, 'RUNTIME-SHA256')
  fs.writeFileSync(list, fs.readFileSync(list, 'utf8').split('\n').filter(line => !line.endsWith('  bridge/demo.html'))
    .map(line => line.endsWith('  extension/manifest.json') ? `${sha(fs.readFileSync(manifest))}  extension/manifest.json` : line).join('\n') + `${sha('// added\n')}  agent/added.mjs\n`)
}

try {
  if (listener()) fail(`port ${PORT} is in use`)
  const one = path.join(staging, 'one/libexec'), two = path.join(staging, 'two/libexec')
  stageRuntime({ out: path.relative(ROOT, one) })
  fs.renameSync(path.join(one, 'LICENSE'), path.join(one, '../LICENSE'))
  for (const file of ['agent/homebrew.mjs', 'agent/groundworks-nudge.mjs', 'bridge/bridge.mjs']) {
    fs.writeFileSync(path.join(one, file), fs.readFileSync(path.join(one, file), 'utf8').replace('#!/usr/bin/env node', `#!${process.execPath}`))
  }
  newer(one, two)
  const version = JSON.parse(fs.readFileSync(path.join(one, 'extension/manifest.json'), 'utf8')).version_name

  if (run(one, '--version').stdout.trim() !== version) fail('--version must print the release')
  const early = run(one, 'status')
  if (early.status !== 1 || !early.stderr.includes('groundworks-nudge setup')) fail('before setup a command must name the next step')
  if (!run(one, 'help').stdout.includes('watch --label')) fail('help must work before setup')
  pass('before setup, the command prints its version and names the next step')

  const first = run(one, 'setup')
  if (first.status !== 0) fail(`setup failed: ${first.stderr}`)
  const extension = path.join(live, 'extension')
  if (!first.stdout.includes(extension)) fail('setup must name the folder Chrome loads')
  const id = sha(extension).slice(0, 32).replace(/[0-9a-f]/g, c => 'abcdefghijklmnop'[parseInt(c, 16)])
  const hosts = path.join(home, process.platform === 'darwin' ? 'Library/Application Support/Google/Chrome/NativeMessagingHosts' : '.config/google-chrome/NativeMessagingHosts')
  const host = JSON.parse(fs.readFileSync(path.join(hosts, 'dev.groundworks.nudge.json'), 'utf8'))
  if (host.allowed_origins[0] !== `chrome-extension://${id}/` || host.path !== path.join(live, 'bridge/native-host-wrapper.sh')) fail(`native host: ${JSON.stringify(host)}`)
  const pid = listener()
  if (!pid || !commandOf(pid).endsWith(` ${live}/bridge/bridge.mjs`)) fail('the bridge must run from the stable folder')
  if (!fs.readFileSync(path.join(home, '.agents/skills/groundworks-nudge/SKILL.md')).equals(fs.readFileSync(path.join(ROOT, 'agent/NUDGE-SKILL.md')))) fail('the Skill must be installed')
  const launched = spawnSync(path.join(home, '.local/bin/groundworks-nudge'), ['status'], { env, encoding: 'utf8' })
  if (JSON.parse(launched.stdout).app !== 'groundworks-nudge') fail('the launcher must reach the running bridge')
  pass('setup activates one stable folder for Chrome, the bridge, the Skill and the command')

  run(one, 'setup')
  if (listener() !== pid) fail('an unchanged setup must not restart the bridge')
  fs.writeFileSync(path.join(live, 'mine.txt'), 'keep')
  const broken = path.join(staging, 'broken/libexec')
  fs.cpSync(path.dirname(one), path.dirname(broken), { recursive: true })
  fs.appendFileSync(path.join(broken, 'INSTALL.md'), 'changed')
  fs.rmSync(path.join(broken, 'extension/queue.js'))
  const incomplete = run(broken, 'setup')
  if (incomplete.status !== 1 || !incomplete.stderr.includes('extension/queue.js') || fs.readFileSync(path.join(live, 'INSTALL.md'), 'utf8').endsWith('changed') || listener() !== pid) fail('an incomplete package must change nothing')
  const stale = run(two, 'status')
  if (!stale.stderr.includes('9.9.9 is installed') || JSON.parse(stale.stdout).app !== 'groundworks-nudge') fail('an upgrade must be announced while the old version keeps working')
  if (run(two, 'setup').status !== 0) fail('upgrading failed')
  const next = listener()
  if (!next || next === pid) fail('an upgrade must restart the bridge')
  if (run(two, 'status').stderr) fail('after setup nothing is left to announce')
  if (fs.existsSync(path.join(live, 'bridge/demo.html')) || !fs.existsSync(path.join(live, 'agent/added.mjs'))) fail('the stable folder must match the new package')
  if (fs.readFileSync(path.join(live, 'mine.txt'), 'utf8') !== 'keep' || !fs.existsSync(path.join(live, 'bridge/native-host-wrapper.sh'))) fail('files outside the package must stay')
  pass('an incomplete package changes nothing; an upgrade is announced, then replaces the old version in place')

  process.kill(next)
  for (let i = 0; i < 30 && listener(); i++) await new Promise(resolve => setTimeout(resolve, 100))
  const foreign = http.createServer((_, res) => res.end('{}'))
  await new Promise(resolve => foreign.listen(PORT, '127.0.0.1', resolve))
  const { spawn } = await import('node:child_process')
  const blocked = await new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(two, 'agent/homebrew.mjs'), 'setup'], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', data => { stderr += data })
    child.on('exit', status => resolve({ status, stderr }))
  })
  const alive = foreign.listening
  await new Promise(resolve => { foreign.closeAllConnections(); foreign.close(resolve) })
  if (blocked.status !== 1 || !blocked.stderr.includes(String(PORT)) || !alive) fail(`a foreign listener must stay and be named: ${JSON.stringify(blocked)}`)
  fs.rmSync(live, { recursive: true }); fs.mkdirSync(live); fs.writeFileSync(path.join(live, 'notes.txt'), 'private')
  if (run(one, 'setup').status !== 1 || fs.readdirSync(live).join() !== 'notes.txt') fail('a foreign folder must be refused untouched')
  pass('foreign listeners and foreign folders are left alone')
  console.log('\nNudge Homebrew setup: ALL PASS')
} finally {
  const pid = listener()
  if (pid && commandOf(pid).includes(home)) process.kill(pid)
  fs.rmSync(staging, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
}
