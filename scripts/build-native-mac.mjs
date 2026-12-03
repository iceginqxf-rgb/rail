import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const swiftSource = join(rootDir, 'native/mac-window-dock.swift')
const outBin = join(rootDir, 'resources/bin/rail-window-dock')
const force = process.argv.includes('--force')

if (process.platform !== 'darwin') {
  console.log('Skipping native macOS window-dock helper on non-macOS host.')
  process.exit(0)
}

if (!existsSync(swiftSource)) {
  throw new Error(`Missing native Swift source: ${swiftSource}`)
}

mkdirSync(dirname(outBin), { recursive: true })

if (!force && existsSync(outBin)) {
  const srcTime = statSync(swiftSource).mtimeMs
  const binTime = statSync(outBin).mtimeMs
  if (binTime >= srcTime) {
    console.log(`Native helper up-to-date: ${outBin}`)
    process.exit(0)
  }
}

console.log('Compiling native macOS window-dock helper...')
execFileSync(
  'xcrun',
  [
    'swiftc',
    '-O',
    '-framework',
    'Cocoa',
    '-framework',
    'ApplicationServices',
    swiftSource,
    '-o',
    outBin
  ],
  { stdio: 'inherit' }
)
chmodSync(outBin, 0o755)
console.log(`Built ${outBin}`)
