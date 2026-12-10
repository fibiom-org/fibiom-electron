import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Run with Electron's Node (see the `test` script): argon2 and
// better-sqlite3-multiple-ciphers are rebuilt for Electron's ABI by postinstall,
// so they don't load under the system Node.
export default defineConfig({
  resolve: {
    alias: { '@renderer': resolve(__dirname, 'src/renderer/src') }
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    setupFiles: ['src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/main/**/*.ts', 'src/renderer/src/**/*.ts'],
      exclude: ['src/test/**', '**/*.test.ts', '**/*.d.ts', '**/types.ts', '**/*-types.ts']
    }
  }
})
