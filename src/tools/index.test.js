import { describe, expect, test, vi, beforeAll, afterAll } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createBluefoxClient } from '../helpers/bluefoxClient.js'
import { createResolveId } from '../helpers/resolveId.js'
import { registerTools, registerHostedTools, collectTools } from './index.js'
import { ANNOTATED_TOOLS, toolAnnotations } from './annotations.js'

// Spins up the real McpServer (every tool registered exactly as index.js would) and a real Client connected over
// the SDK's in-memory transport pair - this is the one test that would catch a broken Zod schema registration,
// which handler-level unit tests can't see. Only the network layer (fetch) is mocked.
describe('MCP server smoke test', () => {
  let client

  beforeAll(async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ status: 201, result: { _id: 'campaign123', name: 'Summer Sale', subject: 'Big discounts', contentType: 'chamaileon', status: 'draft', subscriberListId: 'list123' } })
    })

    const bluefoxClient = createBluefoxClient({ baseUrl: 'https://api.bluefox.email', projectId: 'proj1', apiKey: 'key1' })
    const resolveHelpers = createResolveId(bluefoxClient)

    const server = new McpServer({ name: 'bluefox.email-mcp-test', version: '0.0.1' })
    registerTools(server, { client: bluefoxClient, ...resolveHelpers })

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'test-client', version: '0.0.1' })

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport)
    ])
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  test('lists every registered tool with a valid schema', async () => {
    const { tools } = await client.listTools()
    const names = tools.map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining([
      'create_campaign',
      'create_subscriber_list',
      'create_transactional_email',
      'send_transactional_email'
    ]))
  })

  test('labels every tool as read-only, additive or destructive', async () => {
    const { tools } = await client.listTools()

    expect(tools.map(tool => tool.name).sort()).toEqual([...ANNOTATED_TOOLS].sort())
    for (const tool of tools) {
      expect(tool.title).toBeTruthy()
      expect(tool.annotations).toEqual({ readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean), openWorldHint: expect.any(Boolean) })
    }
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool.annotations]))
    expect(byName.list_segments).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
    expect(byName.create_segment).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false })
    expect(byName.delete_segment).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false })
    expect(byName.send_transactional_email.openWorldHint).toBe(true)
    expect(byName.export_contacts.readOnlyHint).toBe(false)
  })

  test('has no tool that both reads and changes data through an action switch', () => {
    const stub = new Proxy(() => {}, { get: () => stub, apply: () => stub })
    const tools = collectTools({ client: stub, resolveIdOrRequired: stub, resolveIdOptional: stub, resolveId: stub })

    const mixed = tools.filter(tool => tool.config.inputSchema?.action && !toolAnnotations(tool.name).readOnlyHint)
    expect(mixed.map(tool => tool.name)).toEqual([])
  })

  test('refuses to label an unknown tool', () => {
    expect(() => toolAnnotations('manage_segment')).toThrow('No annotations for tool "manage_segment"')
  })

  test('calling create_campaign end-to-end returns a plain-language success message, not raw JSON', async () => {
    const result = await client.callTool({
      name: 'create_campaign',
      arguments: {
        name: 'Summer Sale',
        subject: 'Big discounts',
        body: 'Hello {{contact.name}}',
        subscriberListId: 'list123'
      }
    })

    expect(result.isError).toBeFalsy()
    expect(result.content[0].type).toBe('text')
    expect(result.content[0].text).toContain('Created campaign:')
    expect(result.content[0].text).toContain('"Summer Sale" (id campaign123)')
    expect(result.content[0].text).toContain('Subject: "Big discounts"')
    expect(result.content[0].text).toContain('Status: draft')
  })

  test('a validation-style tool call still round-trips through the real MCP protocol', async () => {
    const result = await client.callTool({
      name: 'create_subscriber_list',
      arguments: { name: 'Newsletter', description: 'Weekly updates' }
    })

    expect(result.isError).toBeFalsy()
    expect(result.content[0].text).toContain('Created subscriber list "Summer Sale"')
  })

  test('a handler error is caught centrally and returned as an isError tool result, not thrown to the client', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ status: 404, error: { name: 'NOT_FOUND', message: 'Contact not found.' } })
    })

    const result = await client.callTool({
      name: 'delete_contact',
      arguments: { email: 'ghost@example.com' }
    })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Contact not found.')
  })
})

describe('MCP server in hosted mode', () => {
  let client

  beforeAll(async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url).includes('/contacts/missing')
      ? { ok: false, status: 404, json: async () => ({ error: { name: 'NOT_FOUND', message: 'Contact not found.' } }) }
      : {
          ok: true,
          status: 201,
          json: async () => ({ status: 201, result: { _id: 'campaign123', name: 'Summer Sale', subject: 'Big discounts', contentType: 'html', status: 'draft', subscriberListId: 'list123' } })
        })

    const projects = ['proj1', 'proj2'].map((projectId, index) => {
      const bluefoxClient = createBluefoxClient({ baseUrl: 'https://api.bluefox.email', projectId, apiKey: `key${index + 1}` })
      return { projectId, name: index ? 'Blog' : 'Shop', access: index ? 'viewer' : undefined, deps: { client: bluefoxClient, ...createResolveId(bluefoxClient) } }
    })
    const server = new McpServer({ name: 'bluefox.email-mcp-test', version: '0.0.1' })
    registerHostedTools(server, projects)

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'test-client', version: '0.0.1' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  test('labels the export tools read-only, since they return the content instead of saving a file', async () => {
    const { tools } = await client.listTools()

    expect(tools.find(tool => tool.name === 'export_contacts').annotations.readOnlyHint).toBe(true)
    expect(tools.find(tool => tool.name === 'delete_segment').annotations.destructiveHint).toBe(true)
  })

  test('hides the params that read or write files on the server', async () => {
    const { tools } = await client.listTools()
    const gallery = tools.find(tool => tool.name === 'upload_gallery_image')
    const campaign = tools.find(tool => tool.name === 'create_campaign')

    expect(gallery.inputSchema.properties.imagePath).toBeUndefined()
    expect(gallery.inputSchema.properties.imageUrl).toBeDefined()
    expect(gallery.inputSchema.properties.imageBase64).toBeDefined()
    expect(gallery.description).not.toContain('imagePath')
    expect(campaign.inputSchema.properties.chamaileonJsonPath).toBeUndefined()
    expect(campaign.inputSchema.properties.chamaileonJson).toBeDefined()
  })

  test('does not mention the hidden file params in any description', async () => {
    const { tools } = await client.listTools()

    for (const tool of tools) {
      expect(JSON.stringify(tool)).not.toMatch(/imagePath|chamaileonJsonPath|chamaileonJsonOutputPath/)
    }
    expect(tools.find(tool => tool.name === 'create_campaign').inputSchema.properties.chamaileonJson.description).toMatch(/^A Chamaileon \(visual editor\) JSON document given inline.*ask them to attach it in the chat/)
    expect(tools.find(tool => tool.name === 'upload_gallery_image').inputSchema.properties.imageBase64.description).toContain('if the user has an image file, ask them to attach it')
  })

  test('describes the export tools as returning the content in the reply', async () => {
    const { tools } = await client.listTools()

    for (const name of ['export_contacts', 'export_domain_dns', 'get_signup_form_embed_html']) {
      const tool = tools.find(item => item.name === name)
      expect(tool.description).toContain('returns it in the reply')
      expect(tool.description).not.toContain('local file')
    }
  })

  test('does not mention the hidden file params in an error', async () => {
    const result = await client.callTool({ name: 'create_campaign', arguments: { name: 'Summer Sale', subject: 'Big discounts', subscriberListId: 'list123', project: 'Shop' } })

    expect(result.isError).toBe(true)
    expect(result.content[1].text).toBe('Provide the email content - either body (html/text) or a Chamaileon JSON (chamaileonJson).')
  })

  test('drops a hidden param passed anyway instead of reading the file', async () => {
    const result = await client.callTool({
      name: 'create_campaign',
      arguments: {
        name: 'Summer Sale',
        subject: 'Big discounts',
        body: 'Hello',
        subscriberListId: 'list123',
        chamaileonJsonPath: '/etc/passwd',
        project: 'Shop'
      }
    })

    expect(result.isError).toBeFalsy()
    expect(result.content[1].text).toContain('Created campaign:')
  })

  test('requires the project on every tool when several are connected', async () => {
    const { tools } = await client.listTools()
    expect(tools[0].inputSchema.properties.project.description).toContain('"Shop" (proj1, full access), "Blog" (proj2, viewer: read only)')
    expect(tools[0].inputSchema.required).toContain('project')

    const result = await client.callTool({ name: 'create_campaign', arguments: { name: 'Summer Sale', subject: 'Big discounts', body: 'Hello', subscriberListId: 'list123' } })
    expect(result.isError).toBe(true)
  })

  test('runs the tool against the project picked by name or id', async () => {
    const args = { name: 'Summer Sale', subject: 'Big discounts', body: 'Hello', subscriberListId: 'list123' }

    const result = await client.callTool({ name: 'create_campaign', arguments: { ...args, project: 'blog' } })
    expect(result.content[0].text).toBe('Project: "Blog" (proj2)')
    expect(globalThis.fetch.mock.calls.at(-1)[0]).toContain('/v1/projectId/proj2/')
    expect(globalThis.fetch.mock.calls.at(-1)[1].headers.Authorization).toBe('Bearer key2')

    await client.callTool({ name: 'create_campaign', arguments: { ...args, project: 'proj1' } })
    expect(globalThis.fetch.mock.calls.at(-1)[0]).toContain('/v1/projectId/proj1/')
  })

  test('answers an unknown project and API failures as tool errors', async () => {
    const unknown = await client.callTool({ name: 'get_contact', arguments: { email: 'a@b.com', project: 'Nope' } })
    expect(unknown.isError).toBe(true)
    expect(unknown.content[0].text).toBe('No connected project "Nope". Connected projects: "Shop" (proj1, full access), "Blog" (proj2, viewer: read only).')

    const failed = await client.callTool({ name: 'get_contact', arguments: { email: 'missing', project: 'Shop' } })
    expect(failed.isError).toBe(true)
    expect(failed.content[0].text).toBe('Project: "Shop" (proj1)')
    expect(failed.content[1].text).toBe('Contact not found.')
  })
})

describe('MCP server in hosted mode with one project', () => {
  test('defaults to the only project and still names it', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ result: { _id: 'c1', email: 'a@b.com' } }) })
    const bluefoxClient = createBluefoxClient({ baseUrl: 'https://api.bluefox.email', projectId: 'proj1', apiKey: 'key1' })
    const server = new McpServer({ name: 'bluefox.email-mcp-test', version: '0.0.1' })
    registerHostedTools(server, [{ projectId: 'proj1', name: 'Shop', deps: { client: bluefoxClient, ...createResolveId(bluefoxClient) } }])
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.0.1' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    const result = await client.callTool({ name: 'get_contact', arguments: { email: 'a@b.com' } })

    expect(result.content[0].text).toBe('Project: "Shop" (proj1)')
    vi.restoreAllMocks()
  })
})
