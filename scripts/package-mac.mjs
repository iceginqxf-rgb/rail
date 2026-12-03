import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const distDir = join(rootDir, 'dist')
const resourcesDir = join(rootDir, 'resources')
const iconPngPath = join(resourcesDir, 'icon.png')
const iconIcnsPath = join(resourcesDir, 'icon.icns')
const appBundleDir = join(distDir, 'Rail.app')
const shouldInstall = process.argv.includes('--install')

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts })
}

function buildIcns() {
  if (!existsSync(iconPngPath)) {
    throw new Error(`Missing source icon PNG: ${iconPngPath}`)
  }

  const iconsetDir = join(distDir, 'Rail.iconset')
  rmSync(iconsetDir, { recursive: true, force: true })
  mkdirSync(iconsetDir, { recursive: true })

  const sizes = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512]
  ]

  for (const [filename, size] of sizes) {
    run('sips', ['-z', String(size), String(size), iconPngPath, '--out', join(iconsetDir, filename)], {
      stdio: 'pipe'
    })
  }
  cpSync(iconPngPath, join(iconsetDir, 'icon_512x512@2x.png'))

  run('iconutil', ['-c', 'icns', iconsetDir, '-o', iconIcnsPath])
  rmSync(iconsetDir, { recursive: true, force: true })
}

function assembleAppBundle() {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
  const electronAppPath = realpathSync(join(rootDir, 'node_modules/electron/dist/Electron.app'))
  const outDir = join(rootDir, 'out')

  if (!existsSync(outDir)) {
    throw new Error(`Missing build output directory: ${outDir}. Run pnpm build first.`)
  }

  rmSync(appBundleDir, { recursive: true, force: true })
  mkdirSync(distDir, { recursive: true })

  run('ditto', [electronAppPath, appBundleDir])

  const contentsDir = join(appBundleDir, 'Contents')
  const bundleResourcesDir = join(contentsDir, 'Resources')

  rmSync(join(bundleResourcesDir, 'default_app.asar'), { force: true })
  rmSync(join(bundleResourcesDir, 'electron.icns'), { force: true })
  cpSync(iconIcnsPath, join(bundleResourcesDir, 'Rail.icns'))

  const appDir = join(bundleResourcesDir, 'app')
  mkdirSync(appDir, { recursive: true })

  writeFileSync(
    join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: pkg.name,
        productName: pkg.productName ?? 'Rail',
        version: pkg.version,
        main: './out/main/index.js'
      },
      null,
      2
    ) + '\n'
  )

  cpSync(outDir, join(appDir, 'out'), { recursive: true })
  mkdirSync(join(appDir, 'resources'), { recursive: true })
  cpSync(iconPngPath, join(appDir, 'resources/icon.png'))

  // Copy only runtime sql.js assets (resolve realpath to dereference pnpm symlinks)
  const sqlJsSrc = realpathSync(join(rootDir, 'node_modules/sql.js'))
  const sqlJsDest = join(appDir, 'node_modules/sql.js')
  mkdirSync(join(sqlJsDest, 'dist'), { recursive: true })
  cpSync(join(sqlJsSrc, 'package.json'), join(sqlJsDest, 'package.json'))
  cpSync(join(sqlJsSrc, 'dist/sql-wasm.js'), join(sqlJsDest, 'dist/sql-wasm.js'))
  cpSync(join(sqlJsSrc, 'dist/sql-wasm.wasm'), join(sqlJsDest, 'dist/sql-wasm.wasm'))

  // Rename binary & update Info.plist
  renameSync(join(contentsDir, 'MacOS/Electron'), join(contentsDir, 'MacOS/Rail'))

  const plistPath = join(contentsDir, 'Info.plist')
  const plistCommands = [
    'Set :CFBundleDisplayName Rail',
    'Set :CFBundleName Rail',
    'Set :CFBundleExecutable Rail',
    'Set :CFBundleIdentifier app.rail.desktop',
    'Set :CFBundleIconFile Rail.icns',
    `Set :CFBundleShortVersionString ${pkg.version}`,
    `Set :CFBundleVersion ${pkg.version}`,
    'Delete :ElectronAsarIntegrity'
  ]
  for (const cmd of plistCommands) {
    run('/usr/libexec/PlistBuddy', ['-c', cmd, plistPath])
  }

  // Ad-hoc sign & verify
  run('codesign', ['--force', '--deep', '--sign', '-', appBundleDir])
  run('codesign', ['--verify', '--deep', '--strict', appBundleDir])
}

function installToApplications() {
  const targetApp = '/Applications/Rail.app'
  rmSync(targetApp, { recursive: true, force: true })
  run('ditto', [appBundleDir, targetApp])
  try {
    run('xattr', ['-cr', targetApp], { stdio: 'pipe' })
  } catch {
    // Ignore if no extended attributes exist
  }
  run('touch', [targetApp])
  console.log(`Installed ${targetApp}`)
}

buildIcns()
assembleAppBundle()
console.log(`Built ${appBundleDir}`)

if (shouldInstall) {
  installToApplications()
}
