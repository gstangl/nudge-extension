#!/usr/bin/env node
// Entry point of the Homebrew package. Homebrew keeps every version in a folder
// of its own and deletes the old one, while Chrome loads an unpacked extension
// from one fixed folder and derives its ID from that path. So Homebrew only
// delivers: `setup` puts the package into one stable folder and activates it
// there, and every other command runs that copy.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bridgeIdentity, compatibleIdentity, ensureBridge } from '../bridge/lifecycle.mjs'
import { resolveStoreDir } from './runtime.mjs'

const ENTRY = fs.realpathSync(fileURLToPath(import.meta.url))
const PACKAGE = path.resolve(path.dirname(ENTRY), '..')
const LIVE = path.join(os.homedir(), '.local/share/groundworks-nudge')
const LAUNCHER = path.join(os.homedir(), '.local/bin/groundworks-nudge')
const PORT = Number(process.env.NUDGE_PORT || 4700)
const cli = root => path.join(root, 'agent/groundworks-nudge.mjs')
const version = root => JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8')).version_name
const die = message => { console.error(message); process.exit(1) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// The package's own inventory: everything setup may write, replace or remove,
// with its SHA-256.
function inventory(root) {
  if (fs.lstatSync(root).isSymbolicLink() || JSON.parse(fs.readFileSync(path.join(root, 'RUNTIME.json'), 'utf8')).kind !== 'groundworks-nudge-portable-runtime') throw new Error('not a Groundworks Nudge package')
  const files = new Map(fs.readFileSync(path.join(root, 'RUNTIME-SHA256'), 'utf8').trim().split('\n').map(line => [line.slice(66), line.slice(0, 64)]))
  if ([...files.keys()].some(file => !file || path.isAbsolute(file) || file.split('/').includes('..'))) throw new Error('unsafe package inventory')
  return files
}

// Read and check the whole package before anything is written.
function readPackage() {
  const files = new Map()
  for (const [file, sha] of inventory(PACKAGE)) {
    // Homebrew moves top-level files such as LICENSE out of the package folder.
    const from = [path.join(PACKAGE, file), path.join(PACKAGE, '..', file)].find(candidate => fs.existsSync(candidate))
    const bytes = from && fs.readFileSync(from)
    if (!bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== sha) die(`The installed package is damaged (${file}). Run: brew reinstall groundworks-nudge`)
    files.set(file, { bytes, mode: fs.statSync(from).mode & 0o111 ? 0o755 : 0o644 })
  }
  // Last, so an interrupted upgrade still knows the previous version's files.
  return files.set('RUNTIME-SHA256', { bytes: fs.readFileSync(path.join(PACKAGE, 'RUNTIME-SHA256')), mode: 0o644 })
}

function copyPackage() {
  let before = []
  if (fs.existsSync(LIVE)) {
    try { before = [...inventory(LIVE).keys()] }
    catch { die(`${LIVE} exists and is not a Groundworks Nudge installation. Move it away, then run setup again.`) }
  }
  const files = readPackage()
  const changed = []
  for (const [file, { bytes, mode }] of files) {
    const to = path.join(LIVE, file)
    if (fs.existsSync(to) && bytes.equals(fs.readFileSync(to))) continue
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.rmSync(to, { force: true })
    fs.writeFileSync(to, bytes, { mode })
    changed.push(file)
  }
  for (const file of before) if (!files.has(file)) { fs.rmSync(path.join(LIVE, file), { force: true }); changed.push(file) }
  return { first: !before.length, changed }
}

const script = (file, args, env = {}) => {
  try { execFileSync('bash', [path.join(LIVE, file), ...args], { env: { ...process.env, ...env }, stdio: 'pipe' }) }
  catch (error) { die(`${file} failed: ${String(error.stderr || error.message).trim()}`) }
}

// Only a process that answers as this user's Nudge bridge and runs a bridge.mjs
// is replaced. Anything else on the port stays, and the person is told.
async function restartBridge(changed) {
  const store = resolveStoreDir(), bridge = path.join(LIVE, 'bridge/bridge.mjs')
  let running = null
  try { running = await bridgeIdentity({ port: PORT }) } catch { /* none, or not ours: ensureBridge tells */ }
  if (running && compatibleIdentity(running, { store })) {
    let pid, command
    try {
      pid = Number(execFileSync('lsof', ['-tnP', `-iTCP:${PORT}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim())
      command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim()
    } catch { /* reported below */ }
    if (!pid || !command?.endsWith('/bridge/bridge.mjs')) return `The running bridge (${running.version}) could not be identified as a process. Stop it yourself, then run: groundworks-nudge ensure-bridge`
    if (command.endsWith(` ${bridge}`) && !changed.length) return null
    // A bridge that runs from the stable folder has seen the new extension files
    // and is telling Chrome to reload them; give that message time to leave.
    if (changed.some(file => file.startsWith('extension/'))) await sleep(1500)
    process.kill(pid)
    for (let i = 0; i < 30; i++) { await sleep(100); try { await bridgeIdentity({ port: PORT }) } catch { break } }
  }
  try { await ensureBridge({ port: PORT, store, bridge }) }
  catch (error) { return `The bridge did not start on port ${PORT}: ${error.message}` }
  return null
}

async function setup(runtime = 'all') {
  if (!['all', 'claude-code', 'codex'].includes(runtime)) die('usage: groundworks-nudge setup [all|claude-code|codex]')
  let previous = null
  try { previous = fs.realpathSync(LAUNCHER) } catch { /* no launcher yet */ }
  const { first, changed } = copyPackage()
  // Homebrew's `opt` path stays the same across versions, its Cellar path does not.
  const prefix = ENTRY.split('/Cellar/')[0]
  const brewed = path.join(prefix, 'opt/groundworks-nudge/bin/groundworks-nudge')
  script('agent/setup-agent.sh', [runtime], { NUDGE_LAUNCHER_TARGET: prefix !== ENTRY && fs.existsSync(brewed) ? brewed : ENTRY })
  script('bridge/install-native-host.sh', [])
  const problem = await restartBridge(changed)
  const extension = path.join(LIVE, 'extension')
  console.log(`Groundworks Nudge ${version(LIVE)} is set up in ${LIVE}`)
  if (first) {
    console.log(`\nOnce, in Chrome:\n  1. Open chrome://extensions and switch on Developer mode.\n  2. Load unpacked, and choose ${extension}\n     (macOS: press Cmd+Shift+G in the dialog and paste the path)`)
    if (previous && !/\/Cellar\/groundworks-nudge\//.test(previous)) console.log(`  3. Remove the older Groundworks Nudge card. The command used to run ${previous}`)
  } else if (changed.some(file => file.startsWith('extension/'))) {
    console.log('Chrome reloads the extension and your localhost tabs if one was open. Otherwise reload its card once in chrome://extensions.')
  }
  console.log('\nOpen agent sessions keep their old watcher until you invoke /groundworks-nudge in them again.')
  if (problem) die(`\n${problem}`)
}

const [command = 'help', ...args] = process.argv.slice(2)
if (command === '--version') console.log(version(PACKAGE))
else if (command === 'setup') await setup(...args)
else {
  const ready = fs.existsSync(cli(LIVE))
  const help = ['help', '--help', '-h'].includes(command)
  if (help) console.log('groundworks-nudge setup [all|claude-code|codex]\n  Activate this Homebrew version. Run it after every install and upgrade.\n')
  else if (!ready) die('Groundworks Nudge is installed, but not set up yet. Run: groundworks-nudge setup')
  else if (version(LIVE) !== version(PACKAGE)) console.error(`Groundworks Nudge ${version(PACKAGE)} is installed, ${version(LIVE)} is still active. Run: groundworks-nudge setup`)
  await import(pathToFileURL(cli(ready ? LIVE : PACKAGE)))
}
