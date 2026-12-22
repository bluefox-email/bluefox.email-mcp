import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { splitTool } from './splitTool.js'

describe('splitTool', () => {
  const tool = {
    inputSchema: { id: z.string().optional().describe('old'), name: z.string().optional() },
    handler: async args => args
  }

  test('builds one tool per part with its own params and fixed args', async () => {
    const [get, rename] = splitTool(tool, [
      { name: 'get_thing', title: 'Get thing', description: 'Gets it.', fixed: { action: 'get' }, params: { id: true } },
      { name: 'rename_thing', title: 'Rename thing', description: 'Renames it.', fixed: { action: 'rename' }, params: { id: 'The thing.', name: z.string() } }
    ])

    expect(get.config.title).toBe('Get thing')
    expect(Object.keys(get.config.inputSchema)).toEqual(['id'])
    expect(get.config.inputSchema.id.description).toBe('old')
    expect(rename.config.inputSchema.id.description).toBe('The thing.')
    expect(rename.config.inputSchema.name.isOptional()).toBe(false)
    expect(await rename.handler({ id: '1', name: 'x', action: 'get' })).toEqual({ id: '1', name: 'x', action: 'rename' })
  })

  test('takes no params when none are given', () => {
    const [list] = splitTool(tool, [{ name: 'list_things', title: 'List things', description: 'Lists them.', fixed: { action: 'list' } }])

    expect(list.config.inputSchema).toEqual({})
  })

  test('refuses a param the combined tool does not have', () => {
    expect(() => splitTool(tool, [{ name: 'get_thing', params: { missing: true } }])).toThrow('get_thing: unknown param "missing"')
  })
})
