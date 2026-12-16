#!/usr/bin/env node
// Build the one release archive: the reviewed runtime with its locked dependency,
// from a clean checkout. It serves the GitHub release and the Homebrew formula.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageRuntime } from './package-runtime.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
if (git('status', '--porcelain')) { console.error('Commit or remove local changes first; the archive must match its commit.'); process.exit(1) }
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8')).version_name
const name = `groundworks-nudge-${version}`
const commit = git('rev-parse', 'HEAD')
const work = path.join('artifacts/safari', `release-${version}-${commit.slice(0, 8)}`)
stageRuntime({ out: path.join(work, name) })
const archive = path.join(ROOT, work, `${name}.tgz`)
// COPYFILE_DISABLE keeps macOS metadata files out of the archive.
execFileSync('tar', ['-czf', archive, '-C', path.join(ROOT, work), name], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
console.log(JSON.stringify({ version, commit, archive, sha256: crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex') }, null, 2))
