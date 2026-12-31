import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('builds core before the root macOS package and installation commands', () => {
  const { scripts } = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8'))
  for (const target of ['package:mac', 'install:mac']) {
    expect(scripts[target]).toBe(`pnpm build:core && pnpm --filter @rail/desktop ${target}`)
  }
})
