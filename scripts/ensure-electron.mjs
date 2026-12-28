// Electron 42+ has no postinstall: the app itself is downloaded on first use. electron-vite and
// package-mac.mjs look for it directly, so fetch it here, repeating a download that was cut off.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const ATTEMPTS = 5
const retryMs = Number(process.env.RAIL_ELECTRON_RETRY_MS ?? 2000)

let installer
try {
  const require = createRequire(import.meta.url)
  installer = join(dirname(require.resolve('electron/package.json')), 'install.js')
} catch {
  console.error('Electron is not installed. Run `pnpm install` first.')
  process.exit(1)
}

for (let attempt = 1; ; attempt++) {
  // Exits right away when this version is already in place.
  const { status, signal } = spawnSync(process.execPath, [installer], { stdio: 'inherit' })
  if (status === 0) break
  if (signal) process.exit(1)
  if (attempt === ATTEMPTS) {
    console.error(
      `Could not download Electron after ${ATTEMPTS} attempts. Check the connection and run the command again.\n` +
        'Behind a proxy, set HTTPS_PROXY and NODE_USE_ENV_PROXY=1 (Node 22.21+). To use a mirror, set ELECTRON_MIRROR.'
    )
    process.exit(1)
  }
  console.warn(`Electron download failed, trying again (${attempt + 1}/${ATTEMPTS})...`)
  await sleep(retryMs * attempt)
}
