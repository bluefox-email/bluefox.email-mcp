import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url)))

// The Grok Build directory shows the version from .plugin/plugin.json, so bump it with package.json.
test('.plugin/plugin.json version matches package.json', () => {
  expect(read('.plugin/plugin.json').version).toBe(read('package.json').version)
})
