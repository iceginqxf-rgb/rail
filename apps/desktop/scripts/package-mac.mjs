import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const distDir = join(rootDir, 'dist')
const resourcesDir = join(rootDir, 'resources')
const iconPngPath = join(resourcesDir, 'icon.png')
const iconIcnsPath = join(resourcesDir, 'icon.icns')
const appBundleDir = join(distDir, 'Rail.app')
const shouldInstall = process.argv.includes('--install')

function resolveSigningIdentity() {
  const override = process.env.RAIL_SIGN_IDENTITY?.trim()
  if (override) {
    return { identity: override, label: 'RAIL_SIGN_IDENTITY' }
  }

  try {
    const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8'
    })
    const candidates = []
    const regex = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]+)"/gm
    for (const match of out.matchAll(regex)) {
      candidates.push({ hash: match[1], name: match[2] })
    }
    const devId = candidates.find((c) => c.name.startsWith('Developer ID Application:'))
    if (devId) {
      return { identity: devId.hash, label: devId.name }
    }
    const appleDev = candidates.find((c) => c.name.startsWith('Apple Development:'))
    if (appleDev) {
      return { identity: appleDev.hash, label: appleDev.name }
    }
  } catch {
    // Fall back to ad-hoc signing when keychain identities are unavailable
  }

  return { identity: '-', label: 'ad-hoc (-)' }
}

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
  const electronAppPath = join(dirname(require.resolve('electron/package.json')), 'dist/Electron.app')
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

  const nativeDockBin = join(resourcesDir, 'bin/rail-window-dock')
  const bundledNativeDockBin = join(appDir, 'resources/bin/rail-window-dock')
  if (existsSync(nativeDockBin)) {
    mkdirSync(dirname(bundledNativeDockBin), { recursive: true })
    cpSync(nativeDockBin, bundledNativeDockBin)
    chmodSync(bundledNativeDockBin, 0o755)
  }

  const railSkillSrc = join(rootDir, 'skills/rail-kanban')
  const bundledRailSkillDest = join(appDir, 'resources/skills/rail-kanban')
  if (existsSync(railSkillSrc)) {
    mkdirSync(dirname(bundledRailSkillDest), { recursive: true })
    cpSync(railSkillSrc, bundledRailSkillDest, { recursive: true })
    const bootstrapScript = join(bundledRailSkillDest, 'scripts/bootstrap-project.sh')
    if (existsSync(bootstrapScript)) {
      chmodSync(bootstrapScript, 0o755)
    }
  }

  // Copy only runtime sql.js assets (resolve realpath to dereference pnpm symlinks)
  const sqlJsSrc = resolve(dirname(require.resolve('sql.js')), '..')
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

  // Sign with stable local Apple certificate when available (preserves TCC grants across rebuilds)
  const { identity, label } = resolveSigningIdentity()
  const tsArgs = identity === '-' ? [] : ['--timestamp=none']
  console.log(`Signing Rail.app using: ${label}`)
  if (existsSync(bundledNativeDockBin)) {
    run('codesign', ['--force', ...tsArgs, '--sign', identity, bundledNativeDockBin])
  }
  run('codesign', ['--force', '--deep', ...tsArgs, '--sign', identity, appBundleDir])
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
  const lsregister =
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
  try {
    run(lsregister, ['-f', targetApp], { stdio: 'ignore', timeout: 5000 })
  } catch {
    // Installation is complete even if Launch Services cannot refresh the icon.
  }
  console.log(`Installed ${targetApp}`)
}

buildIcns()
assembleAppBundle()
console.log(`Built ${appBundleDir}`)

if (shouldInstall) {
  installToApplications()
}
