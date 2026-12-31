import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/** Runs the script in a folder whose Electron installer fails a set number of times. */
describe('ensure-electron', () => {
  let dir: string
  const calls = () => join(dir, 'calls')
  const attempts = () => (existsSync(calls()) ? readFileSync(calls(), 'utf8').length : 0)

  const installElectron = (failures: number) => {
    const pkg = join(dir, 'node_modules/electron')
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, 'package.json'), '{"name":"electron","version":"0.0.0"}')
    writeFileSync(
      join(pkg, 'install.js'),
      `const fs = require('fs')
fs.appendFileSync(${JSON.stringify(calls())}, '.')
process.exit(fs.readFileSync(${JSON.stringify(calls())}).length > ${failures} ? 0 : 1)`
    )
  }
  const run = () =>
    spawnSync(process.execPath, [join(dir, 'scripts/ensure-electron.mjs')], {
      encoding: 'utf8',
      // pnpm can expose the real workspace Electron to the missing-dependency fixture.
      env: { ...process.env, NODE_PATH: '', RAIL_ELECTRON_RETRY_MS: '1' }
    })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rail-electron-'))
    mkdirSync(join(dir, 'scripts'))
    copyFileSync(join(__dirname, '../scripts/ensure-electron.mjs'), join(dir, 'scripts/ensure-electron.mjs'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('runs the installer once when it succeeds', () => {
    installElectron(0)
    expect(run()).toMatchObject({ status: 0, stderr: '' })
    expect(attempts()).toBe(1)
  })

  it('repeats a failed download until it succeeds', () => {
    installElectron(2)
    expect(run().status).toBe(0)
    expect(attempts()).toBe(3)
  })

  it('stops after five failures and says what to do', () => {
    installElectron(99)
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('ELECTRON_MIRROR')
    expect(attempts()).toBe(5)
  })

  it('asks for pnpm install when dependencies are missing', () => {
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('pnpm install')
  })
})
