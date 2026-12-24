import { describe, expect, test, vi, beforeEach } from 'vitest'
import { createContactOpsTools } from './contactOps.js'
import { createResolveId } from '../helpers/resolveId.js'
import { createFakeClient } from '../helpers/fakeClient.js'
import { actionHandle } from '../helpers/actionHandle.js'
import fs from 'fs/promises'

vi.mock('fs/promises', () => ({
  default: { writeFile: vi.fn().mockResolvedValue(undefined) }
}))

function setup (extra = {}) {
  const client = createFakeClient()
  const { resolveIdOrRequired } = createResolveId(client)
  const tools = createContactOpsTools({ client, resolveIdOrRequired, ...extra })
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]))
  const bulkUpdate = actionHandle(tools, { delete: 'bulk_delete_contacts', add_tags: 'bulk_add_contact_tags', remove_tags: 'bulk_remove_contact_tags', add_to_suppression_list: 'bulk_suppress_contacts', subscribe_to_list: 'bulk_subscribe_contacts_to_list', unsubscribe_from_list: 'bulk_unsubscribe_contacts_from_list' })
  const cleanContacts = actionHandle(tools, args => args.deleteContacts ? 'delete_suppressed_contacts' : 'find_suppressed_contacts')
  return { client, ...byName, bulk_update_contacts: bulkUpdate, clean_contacts: cleanContacts }
}

beforeEach(() => {
  fs.writeFile.mockClear()
})

describe('bulk_update_contacts', () => {
  test('asks for triggerAutomations before subscribing to a list', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()

    const result = await bulkUpdate.handler({ emails: ['a@example.com'], action: 'subscribe_to_list', subscriberListId: 'list1' })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toBe('Nothing changed yet. Ask the user whether this list\'s automations should start for these contacts, then call again with triggerAutomations true or false.')
  })

  test('deletes contacts', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.del.mockResolvedValue({})

    const result = await bulkUpdate.handler({ emails: ['a@example.com', 'b@example.com'], action: 'delete' })

    expect(client.del).toHaveBeenCalledWith('/contacts/a%40example.com')
    expect(client.del).toHaveBeenCalledWith('/contacts/b%40example.com')
    expect(result.content[0].text).toBe('Deleted 2/2 contact(s).')
  })

  test('adds tags, merging with the contact\'s existing tags', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.get.mockResolvedValue({ tags: ['existing'] })
    client.patch.mockResolvedValue({})

    await bulkUpdate.handler({ emails: ['a@example.com'], action: 'add_tags', tags: ['vip'] })

    expect(client.patch).toHaveBeenCalledWith('/contacts/a%40example.com', { tags: ['existing', 'vip'] })
  })

  test('adds tags when the contact has none yet and no tags were passed', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.get.mockResolvedValue({})
    client.patch.mockResolvedValue({})

    await bulkUpdate.handler({ emails: ['a@example.com'], action: 'add_tags' })

    expect(client.patch).toHaveBeenCalledWith('/contacts/a%40example.com', { tags: [] })
  })

  test('removes tags', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.get.mockResolvedValue({ tags: ['existing', 'vip'] })
    client.patch.mockResolvedValue({})

    await bulkUpdate.handler({ emails: ['a@example.com'], action: 'remove_tags', tags: ['vip'] })

    expect(client.patch).toHaveBeenCalledWith('/contacts/a%40example.com', { tags: ['existing'] })
  })

  test('adds to the suppression list', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.post.mockResolvedValue({})

    const result = await bulkUpdate.handler({ emails: ['a@example.com'], action: 'add_to_suppression_list' })

    expect(client.post).toHaveBeenCalledWith('/suppression-list', { email: 'a@example.com' })
    expect(result.content[0].text).toBe('Suppressed 1/1 contact(s).')
  })

  test('subscribes to a list resolved by id through the bulk import', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.post.mockResolvedValue({ imported: 1, alreadyOnList: 0, errors: [] })

    const result = await bulkUpdate.handler({ emails: ['a@example.com'], action: 'subscribe_to_list', subscriberListId: 'list1', triggerAutomations: true })

    expect(client.post).toHaveBeenCalledWith('/subscriber-lists/list1/import', { contacts: [{ email: 'a@example.com' }], triggerAutomations: true })
    expect(result.content[0].text).toBe('Subscribed 1/1 contact(s).')
  })

  test('reports contacts already on the list and failed rows when subscribing', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.post.mockResolvedValue({ imported: 1, alreadyOnList: 1, errors: [{ email: 'bad', message: 'Invalid email format' }] })

    const result = await bulkUpdate.handler({ emails: ['a@example.com', 'b@example.com', 'bad'], action: 'subscribe_to_list', subscriberListId: 'list1', triggerAutomations: false })

    expect(result.content[0].text).toBe('Subscribed 1/3 contact(s). 1 were already on the list and kept their current status. Failed (1): bad: Invalid email format')
  })

  test('subscribes large batches in chunks of 1000', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.post.mockImplementation((path, body) => Promise.resolve({ imported: body.contacts.length, alreadyOnList: 0, errors: [] }))

    const emails = Array.from({ length: 1200 }, (_, i) => `c${i}@example.com`)
    const result = await bulkUpdate.handler({ emails, action: 'subscribe_to_list', subscriberListId: 'list1', triggerAutomations: false })

    expect(client.post).toHaveBeenCalledTimes(2)
    expect(result.content[0].text).toBe('Subscribed 1200/1200 contact(s).')
  })

  test('does not create contacts that do not exist when subscribing', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.get.mockImplementation(path => {
      if (path === '/contacts/missing%40example.com') {
        return Promise.reject(Object.assign(new Error('Contact not found.'), { status: 404 }))
      }
      if (path === '/contacts/broken%40example.com') {
        return Promise.reject(Object.assign(new Error('Server error'), { status: 500 }))
      }
      return Promise.resolve({ email: 'a@example.com' })
    })
    client.post.mockResolvedValue({ imported: 1, alreadyOnList: 0, errors: [] })

    const result = await bulkUpdate.handler({ emails: ['a@example.com', 'missing@example.com', 'broken@example.com'], action: 'subscribe_to_list', subscriberListId: 'list1', triggerAutomations: false })

    expect(client.post).toHaveBeenCalledWith('/subscriber-lists/list1/import', { contacts: [{ email: 'a@example.com' }], triggerAutomations: false })
    expect(result.content[0].text).toBe('Subscribed 1/3 contact(s). Failed (2): missing@example.com: no contact with this email - create it first; broken@example.com: Server error')
  })

  test('unsubscribes from a list resolved by name', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ _id: 'list1' }] })
    client.patch.mockResolvedValue({})

    const result = await bulkUpdate.handler({ emails: ['a@example.com'], action: 'unsubscribe_from_list', subscriberListName: 'Newsletter' })

    expect(client.patch).toHaveBeenCalledWith('/subscriber-lists/list1/subscribers/a%40example.com', { status: 'unsubscribed' })
    expect(result.content[0].text).toBe('Unsubscribed 1/1 contact(s).')
  })

  test('reports per-row failures and truncates beyond the shown maximum', async () => {
    const { client, bulk_update_contacts: bulkUpdate } = setup()
    client.del.mockRejectedValue(new Error('boom'))

    const emails = Array.from({ length: 12 }, (_, i) => `c${i}@example.com`)
    const result = await bulkUpdate.handler({ emails, action: 'delete' })

    expect(result.content[0].text).toContain('Deleted 0/12 contact(s).')
    expect(result.content[0].text).toContain('Failed (12):')
    expect(result.content[0].text).toContain('; ...')
  })
})

describe('clean_contacts', () => {
  test('reports nothing suppressed', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get.mockResolvedValue({ count: 0, items: [] })

    const result = await cleanContacts.handler({ reason: 'bounce' })

    expect(client.get).toHaveBeenCalledWith('/suppression-list', { filter: { reason: 'bounce' }, limit: 30, skip: 0 })
    expect(client.get).toHaveBeenCalledWith('/suppression-list', { filter: { reason: 'bounce (imported)' }, limit: 30, skip: 0 })
    expect(result.content[0].text).toBe('No contacts are suppressed for "bounce".')
  })

  test('includes entries added by a contact import', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get
      .mockResolvedValueOnce({ count: 1, items: [{ email: 'a@example.com' }] })
      .mockResolvedValueOnce({ count: 1, items: [{ email: 'b@example.com' }] })

    const result = await cleanContacts.handler({ reason: 'bounce' })

    expect(result.content[0].text).toBe('2 contact(s) suppressed for "bounce": a@example.com, b@example.com. Use delete_suppressed_contacts to delete them.')
  })

  test('pages through every suppressed entry, not just the first page', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    const firstPage = Array.from({ length: 30 }, (_, i) => ({ email: `c${i}@example.com` }))
    client.get
      .mockResolvedValueOnce({ count: 31, items: firstPage })
      .mockResolvedValueOnce({ count: 31, items: [{ email: 'last@example.com' }] })
      .mockResolvedValueOnce({ count: 0, items: [] })
    client.del.mockResolvedValue({})

    const result = await cleanContacts.handler({ reason: 'bounce', deleteContacts: true, confirm: true })

    expect(client.get).toHaveBeenCalledWith('/suppression-list', { filter: { reason: 'bounce' }, limit: 30, skip: 30 })
    expect(client.del).toHaveBeenCalledWith('/contacts/last%40example.com')
    expect(result.content[0].text).toBe('Deleted 31/31 contact(s).')
  })

  test('reports matching contacts without deleting by default', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get.mockResolvedValueOnce({ count: 2, items: [{ email: 'a@example.com' }, { email: 'b@example.com' }] }).mockResolvedValueOnce({ count: 0, items: [] })

    const result = await cleanContacts.handler({ reason: 'complaint' })

    expect(client.del).not.toHaveBeenCalled()
    expect(result.content[0].text).toBe('2 contact(s) suppressed for "complaint": a@example.com, b@example.com. Use delete_suppressed_contacts to delete them.')
  })

  test('truncates the report beyond the shown maximum', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    const items = Array.from({ length: 12 }, (_, i) => ({ email: `c${i}@example.com` }))
    client.get.mockResolvedValueOnce({ count: 12, items }).mockResolvedValueOnce({ count: 0, items: [] })

    const result = await cleanContacts.handler({ reason: 'bounce' })

    expect(result.content[0].text).toContain(', ...')
  })

  test('only previews a delete without confirm', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get.mockResolvedValueOnce({ count: 1, items: [{ email: 'a@example.com' }] }).mockResolvedValueOnce({ count: 0, items: [] })

    const result = await cleanContacts.handler({ reason: 'bounce', deleteContacts: true })

    expect(client.del).not.toHaveBeenCalled()
    expect(result.content[0].text).toBe('1 contact(s) suppressed for "bounce": a@example.com. Nothing deleted yet - call delete_suppressed_contacts again with confirm: true once the user has reviewed this and agreed.')
  })

  test('deletes matching contacts when deleteContacts is true', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get.mockResolvedValueOnce({ count: 2, items: [{ email: 'a@example.com' }, { email: 'b@example.com' }] }).mockResolvedValueOnce({ count: 0, items: [] })
    client.del.mockResolvedValue({})

    const result = await cleanContacts.handler({ reason: 'bounce', deleteContacts: true, confirm: true })

    expect(client.del).toHaveBeenCalledWith('/contacts/a%40example.com')
    expect(client.del).toHaveBeenCalledWith('/contacts/b%40example.com')
    expect(result.content[0].text).toBe('Deleted 2/2 contact(s).')
  })

  test('treats an already-missing contact as success, not a failure', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get.mockResolvedValueOnce({ count: 1, items: [{ email: 'a@example.com' }] }).mockResolvedValueOnce({ count: 0, items: [] })
    const notFound = new Error('Contact not found.')
    notFound.name = 'NOT_FOUND'
    client.del.mockRejectedValue(notFound)

    const result = await cleanContacts.handler({ reason: 'bounce', deleteContacts: true, confirm: true })

    expect(result.content[0].text).toBe('Deleted 0/1 contact(s). 1 suppressed email(s) had no contact to delete.')
  })

  test('surfaces a real deletion failure', async () => {
    const { client, clean_contacts: cleanContacts } = setup()
    client.get.mockResolvedValueOnce({ count: 1, items: [{ email: 'a@example.com' }] }).mockResolvedValueOnce({ count: 0, items: [] })
    const serverError = new Error('Something went wrong.')
    serverError.name = 'INTERNAL_SERVER_ERROR'
    client.del.mockRejectedValue(serverError)

    const result = await cleanContacts.handler({ reason: 'bounce', deleteContacts: true, confirm: true })

    expect(result.content[0].text).toBe('Deleted 0/1 contact(s). Failed (1): a@example.com: Something went wrong.')
  })
})

describe('export_contacts', () => {
  test('reports when there are no contacts', async () => {
    const { client, export_contacts: exportContacts } = setup()
    client.get.mockResolvedValue({ count: 0, items: [] })

    const result = await exportContacts.handler({})

    expect(result.content[0].text).toBe('This project has no contacts to export.')
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  test('pages through all contacts and writes a CSV file', async () => {
    const { client, export_contacts: exportContacts } = setup()
    const page1Items = Array.from({ length: 100 }, (_, i) => ({ email: `c${i}@example.com`, name: 'N', tags: ['vip'], _lists: ['Newsletter'], plan: 'pro' }))
    const page2Items = [{ email: 'last@example.com', tags: [], _lists: [] }]
    client.get
      .mockResolvedValueOnce({ count: 101, items: page1Items })
      .mockResolvedValueOnce({ count: 101, items: page2Items })

    const result = await exportContacts.handler({})

    expect(client.get).toHaveBeenCalledWith('/contacts', { limit: 100, skip: 0 })
    expect(client.get).toHaveBeenCalledWith('/contacts', { limit: 100, skip: 100 })
    expect(fs.writeFile).toHaveBeenCalledTimes(1)
    const [filePath, csv] = fs.writeFile.mock.calls[0]
    expect(filePath).toMatch(/bluefox-contacts-export-.*\.csv$/)
    expect(csv).toContain('email,name,tags,_lists,plan')
    expect(csv).toContain('last@example.com')
    expect(result.content[0].text).toContain('Exported 101 contact(s) to')
  })

  test('handles a row with no tags, lists, or custom fields', async () => {
    const { client, export_contacts: exportContacts } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ email: 'a@example.com' }] })

    await exportContacts.handler({})

    const [, csv] = fs.writeFile.mock.calls[0]
    expect(csv).toBe('email,name,tags,_lists,lastOpenDate,lastClickDate,lastReceiveDate,createdAt,updatedAt\na@example.com,,,,,,,,')
  })

  test('includes engagement dates and timestamps when present', async () => {
    const { client, export_contacts: exportContacts } = setup()
    client.get.mockResolvedValue({
      count: 1,
      items: [{
        email: 'a@example.com',
        lastOpenDate: '2026-01-05T00:00:00.000Z',
        lastClickDate: '2026-01-06T00:00:00.000Z',
        lastReceiveDate: '2026-01-07T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z'
      }]
    })

    await exportContacts.handler({})

    const [, csv] = fs.writeFile.mock.calls[0]
    expect(csv).toContain('2026-01-05T00:00:00.000Z,2026-01-06T00:00:00.000Z,2026-01-07T00:00:00.000Z,2026-01-01T00:00:00.000Z,2026-01-02T00:00:00.000Z')
  })

  test('escapes values containing commas or quotes', async () => {
    const { client, export_contacts: exportContacts } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ email: 'a@example.com', name: 'Smith, "Ada"', tags: [], _lists: [] }] })

    await exportContacts.handler({})

    const [, csv] = fs.writeFile.mock.calls[0]
    expect(csv).toContain('"Smith, ""Ada"""')
  })

  test('hosted mode returns the CSV inline instead of writing a file', async () => {
    const { client, export_contacts: exportContacts } = setup({ hosted: true })
    client.get.mockResolvedValue({ count: 1, items: [{ email: 'a@example.com' }] })

    const result = await exportContacts.handler({})

    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(result.content[0].text).toBe('Exported 1 contact(s):\nemail,name,tags,_lists,lastOpenDate,lastClickDate,lastReceiveDate,createdAt,updatedAt\na@example.com,,,,,,,,')
  })
})

describe('resend_verification_email', () => {
  test('resends by list id', async () => {
    const { client, resend_verification_email: resend } = setup()
    client.post.mockResolvedValue({})

    const result = await resend.handler({ email: 'a@example.com', subscriberListId: 'list1' })

    expect(client.post).toHaveBeenCalledWith('/subscriber-lists/list1/contacts/a%40example.com/resend-verification-email')
    expect(result.content[0].text).toBe('Resent the verification email to a@example.com.')
  })

  test('resolves the list by name first', async () => {
    const { client, resend_verification_email: resend } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ _id: 'list2' }] })
    client.post.mockResolvedValue({})

    await resend.handler({ email: 'a@example.com', subscriberListName: 'Newsletter' })

    expect(client.post).toHaveBeenCalledWith('/subscriber-lists/list2/contacts/a%40example.com/resend-verification-email')
  })
})
