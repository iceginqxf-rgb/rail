import { configDefaults, defineConfig } from 'vitest/config'

// Workspace packages run their own test suites, including Node's test runner.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'packages/**', 'apps/**', '.workstream/**']
  }
})
