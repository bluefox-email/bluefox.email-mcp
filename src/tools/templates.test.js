import { describe, expect, test } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createTemplateTools } from './templates.js'
import { createResolveId } from '../helpers/resolveId.js'
import { createFakeClient } from '../helpers/fakeClient.js'
import { actionHandle } from '../helpers/actionHandle.js'

function setup () {
  const client = createFakeClient()
  const { resolveIdOrRequired } = createResolveId(client)
  const manageTemplates = actionHandle(createTemplateTools({ client, resolveIdOrRequired }), { list: 'list_templates', get: 'get_template', create: 'create_template', update: 'update_template', delete: 'delete_template' })
  return { client, manageTemplates }
}

describe('manage_templates', () => {
  test('list reports no templates yet', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockResolvedValue({ count: 0, items: [] })

    const result = await manageTemplates.handler({ action: 'list' })
    expect(result.content[0].text).toBe('No templates exist yet.')
  })

  test('list summarizes templates and notes when more exist', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockResolvedValue({ count: 5, items: [{ name: 'Welcome' }] })

    const result = await manageTemplates.handler({ action: 'list' })
    expect(result.content[0].text).toBe('5 template(s): Welcome (more not shown).')
  })

  test('list omits the "more not shown" note when every template was returned', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ name: 'Welcome' }] })

    const result = await manageTemplates.handler({ action: 'list' })
    expect(result.content[0].text).toBe('1 template(s): Welcome.')
  })

  test('get resolves by name and summarizes with previewText, tags, and onProjectCreation', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockImplementation(async path => {
      if (path === '/templates') {
        return { items: [{ _id: 'tmpl123' }] }
      }
      return { _id: 'tmpl123', name: 'Welcome', subject: 'Hi!', previewText: 'Glad you joined', tags: ['onboarding'], onProjectCreation: 'set-as-transactional' }
    })

    const result = await manageTemplates.handler({ action: 'get', templateName: 'Welcome' })
    expect(result.content[0].text).toBe('"Welcome" (id tmpl123) - subject: "Hi!", preview: "Glad you joined". Tags: onboarding. On new project creation: set-as-transactional.')
  })

  test('get saves the visual content to chamaileonJsonOutputPath', async () => {
    const { client, manageTemplates } = setup()
    const document = { body: { children: [] } }
    client.get.mockResolvedValue({ _id: 'tmpl123', name: 'Welcome', subject: 'Hi!', document })
    const outputPath = path.join(os.tmpdir(), `template-export-${Date.now()}.json`)

    const result = await manageTemplates.handler({ action: 'get', templateId: 'tmpl123', chamaileonJsonOutputPath: outputPath })
    expect(result.content[0].text).toBe(`"Welcome" (id tmpl123) - subject: "Hi!". Tags: none. On new project creation: do-nothing.\nSaved the Chamaileon JSON to: ${outputPath}`)
    expect(JSON.parse(await fs.readFile(outputPath, 'utf8'))).toEqual(document)
    await fs.rm(outputPath)
  })

  test('get reports no previewText, tags, or onProjectCreation gracefully', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockResolvedValue({ _id: 'tmpl123', name: 'Welcome', subject: 'Hi!' })

    const result = await manageTemplates.handler({ action: 'get', templateId: 'tmpl123' })
    expect(result.content[0].text).toBe('"Welcome" (id tmpl123) - subject: "Hi!". Tags: none. On new project creation: do-nothing.')
  })

  test('create duplicates a source template resolved by id, overriding every metadata field', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockResolvedValue({ name: 'Welcome', subject: 'Old subject', previewText: 'Old preview', document: { blocks: ['a'] }, tags: ['old'], onProjectCreation: 'do-nothing' })
    client.post.mockResolvedValue({ _id: 'tmpl456', name: 'Welcome v2', subject: 'New subject', previewText: 'New preview', tags: ['new'], onProjectCreation: 'set-as-transactional' })

    const result = await manageTemplates.handler({
      action: 'create',
      sourceTemplateId: 'tmpl123',
      name: 'Welcome v2',
      subject: 'New subject',
      previewText: 'New preview',
      tags: ['new'],
      onProjectCreation: 'set-as-transactional'
    })

    expect(client.get).toHaveBeenCalledWith('/templates/tmpl123')
    expect(client.post).toHaveBeenCalledWith('/templates', {
      name: 'Welcome v2',
      subject: 'New subject',
      document: { blocks: ['a'] },
      tags: ['new'],
      previewText: 'New preview',
      onProjectCreation: 'set-as-transactional'
    })
    expect(result.content[0].text).toContain('Created template (from a copy of "Welcome"):')
    expect(result.content[0].text).toContain('"Welcome v2" (id tmpl456)')
  })

  test('create resolves the source template by name and defaults metadata to the source\'s own values', async () => {
    const { client, manageTemplates } = setup()
    client.get.mockImplementation(async path => {
      if (path === '/templates') {
        return { items: [{ _id: 'tmpl123' }] }
      }
      return { name: 'Welcome', subject: 'Old subject', previewText: 'Old preview', document: { blocks: ['a'] }, tags: ['old'], onProjectCreation: 'do-nothing' }
    })
    client.post.mockResolvedValue({ _id: 'tmpl456', name: 'Welcome copy' })

    await manageTemplates.handler({ action: 'create', sourceTemplateName: 'Welcome', name: 'Welcome copy' })

    expect(client.post).toHaveBeenCalledWith('/templates', {
      name: 'Welcome copy',
      subject: 'Old subject',
      document: { blocks: ['a'] },
      tags: ['old'],
      previewText: 'Old preview',
      onProjectCreation: 'do-nothing'
    })
  })

  test('update sends only the given metadata fields and returns the resulting detail', async () => {
    const { client, manageTemplates } = setup()
    client.patch.mockResolvedValue({ _id: 'tmpl123', name: 'Welcome v2', subject: 'New subject', previewText: 'New preview', tags: ['onboarding', 'v2'], onProjectCreation: 'set-as-triggered' })

    const result = await manageTemplates.handler({
      action: 'update',
      templateId: 'tmpl123',
      newName: 'Welcome v2',
      subject: 'New subject',
      previewText: 'New preview',
      tags: ['onboarding', 'v2'],
      onProjectCreation: 'set-as-triggered'
    })

    expect(client.patch).toHaveBeenCalledWith('/templates/tmpl123', {
      name: 'Welcome v2',
      subject: 'New subject',
      previewText: 'New preview',
      tags: ['onboarding', 'v2'],
      onProjectCreation: 'set-as-triggered'
    })
    expect(result.content[0].text).toContain('Updated template:')
    expect(result.content[0].text).toContain('On new project creation: set-as-triggered.')
  })

  test('update with no fields given sends an empty patch', async () => {
    const { client, manageTemplates } = setup()
    client.patch.mockResolvedValue({ name: 'Welcome' })

    await manageTemplates.handler({ action: 'update', templateId: 'tmpl123' })
    expect(client.patch).toHaveBeenCalledWith('/templates/tmpl123', {})
  })

  test('delete removes a template by id', async () => {
    const { client, manageTemplates } = setup()
    client.del.mockResolvedValue({})

    const result = await manageTemplates.handler({ action: 'delete', templateId: 'tmpl123' })

    expect(client.del).toHaveBeenCalledWith('/templates/tmpl123')
    expect(result.content[0].text).toBe('Deleted the template.')
  })
})

describe('manage_templates with a Chamaileon JSON', () => {
  const chamaileonJson = JSON.stringify({ body: { children: [] } })

  test('create uploads it instead of copying a source template', async () => {
    const { client, manageTemplates } = setup()
    client.post.mockResolvedValue({ _id: 'tmpl123', name: 'Imported', subject: 'Hello' })

    const result = await manageTemplates.handler({ action: 'create', name: 'Imported', subject: 'Hello', chamaileonJson })

    expect(client.get).not.toHaveBeenCalled()
    expect(client.post).toHaveBeenCalledWith('/templates', { name: 'Imported', subject: 'Hello', document: expect.objectContaining({ body: expect.objectContaining({ type: 'body', children: [] }) }) })
    expect(result.content[0].text).toContain('Created template (from the uploaded Chamaileon JSON):')
  })

  test('update replaces the template\'s visual content', async () => {
    const { client, manageTemplates } = setup()
    client.patch.mockResolvedValue({ _id: 'tmpl123', name: 'Welcome', subject: 'Hello' })

    await manageTemplates.handler({ action: 'update', templateId: 'tmpl123', chamaileonJson })

    expect(client.patch).toHaveBeenCalledWith('/templates/tmpl123', { document: expect.objectContaining({ body: expect.objectContaining({ type: 'body', children: [] }) }) })
  })
})
