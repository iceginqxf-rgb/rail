import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { build, type Rollup } from 'vite'

/**
 * Bundles the renderer's store, entered through i18n as the components do, and runs the bundle once
 * per launch. The saved language used to be lost only in the bundle, where module order decides
 * whether the storage key exists yet, so testing `i18n/core` alone would miss it.
 */
const KEY = 'rail.language.v1'
const ENTRY = 'rail-language-entry'
const SRC = resolve(__dirname, '../src/renderer/src')
let code = ''

interface LanguageState {
  language: string
  setLanguage: (language: string) => void
}

beforeAll(async () => {
  const result = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: ENTRY,
        resolveId: (id) => (id === ENTRY ? id : null),
        load: (id) =>
          id === ENTRY
            ? `import ${JSON.stringify(join(SRC, 'i18n/index.ts'))}
               export { useRailStore } from ${JSON.stringify(join(SRC, 'store/useRailStore.ts'))}`
            : null
      }
    ],
    build: {
      write: false,
      ssr: true,
      rollupOptions: { input: ENTRY, output: { format: 'cjs', inlineDynamicImports: true } }
    },
    ssr: { noExternal: true }
  })) as Rollup.RollupOutput
  code = result.output[0].code
}, 60_000)

function launch(stored: Record<string, string>): LanguageState {
  const localStorage = {
    getItem: (key: string) => stored[key] ?? null,
    setItem: (key: string, value: string) => void (stored[key] = value)
  }
  const exports = {} as { useRailStore: { getState: () => LanguageState } }
  new Function('exports', 'require', 'localStorage', code)(
    exports,
    createRequire(__filename),
    localStorage
  )
  return exports.useRailStore.getState()
}

describe('language preference across restarts', () => {
  it.each(['zh-CN', 'en-US'])('keeps %s after it was picked by hand', (picked) => {
    const stored: Record<string, string> = {}
    launch(stored).setLanguage(picked)
    expect(launch(stored).language).toBe(picked)
  })

  it('follows the system when nothing, "system", or an unknown value is stored', () => {
    expect(launch({}).language).toBe('system')
    expect(launch({ [KEY]: 'system' }).language).toBe('system')
    expect(launch({ [KEY]: 'fr-FR' }).language).toBe('system')
  })
})
