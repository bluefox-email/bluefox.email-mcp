import { describe, expect, test } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createAutomationTools } from './automations.js'
import { createResolveId } from '../helpers/resolveId.js'
import { createFakeClient } from '../helpers/fakeClient.js'
import { actionHandle } from '../helpers/actionHandle.js'

function setup () {
  const client = createFakeClient()
  const { resolveIdOrRequired, resolveIdOptional } = createResolveId(client)
  const tools = createAutomationTools({ client, resolveIdOrRequired, resolveIdOptional })
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]))
  byName.manage_automation = actionHandle(tools, { list: 'list_automations', get: 'get_automation', create: 'create_automation', update_name: 'rename_automation', delete: 'delete_automation' })
  byName.manage_automation_trigger = actionHandle(tools, { get: 'get_automation_trigger', set: 'set_automation_trigger' })
  byName.manage_automation_exit_criteria = actionHandle(tools, { get: 'get_automation_exit_criteria', set: 'set_automation_exit_criteria', clear: 'clear_automation_exit_criteria' })
  byName.manage_automation_node = actionHandle(tools, { add: 'add_automation_step', update: 'update_automation_step', delete: 'delete_automation_step', restore: 'restore_automation_step' })
  byName.manage_automation_email_content = actionHandle(tools, { list: 'list_automation_emails', get: 'get_automation_email', update: 'update_automation_email' })
  byName.manage_automation_running_contacts = actionHandle(tools, { counts: 'get_automation_step_counts', list: 'list_automation_step_contacts', exclude: 'exclude_automation_contacts' })
  return { client, tools, byName }
}

const baseAutomation = {
  _id: 'auto1',
  name: 'Welcome flow',
  status: 'draft',
  trigger: { type: 'contact-added', subscriberListId: 'list1' },
  exitCriteria: { active: false },
  sequence: []
}

describe('manage_automation', () => {
  test('list reports no automations yet', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 0, items: [] })

    const result = await byName.manage_automation.handler({ action: 'list' })
    expect(result.content[0].text).toBe('No automations are defined yet.')
    expect(client.get).toHaveBeenCalledWith('/automations', { limit: 30 })
  })

  test('list summarizes automations and notes when more exist', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 5, items: [{ name: 'Welcome flow', _id: 'auto1', status: 'active' }] })

    const result = await byName.manage_automation.handler({ action: 'list' })
    expect(result.content[0].text).toContain('5 automation(s):')
    expect(result.content[0].text).toContain('"Welcome flow" (id auto1) - active')
    expect(result.content[0].text).toContain('(more not shown)')
  })

  test('list omits the "more not shown" note when every automation was returned', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ name: 'Welcome flow', _id: 'auto1', status: 'active' }] })

    const result = await byName.manage_automation.handler({ action: 'list' })
    expect(result.content[0].text).not.toContain('more not shown')
  })

  test('create without basedOn and without a trigger type reports the requirement instead of posting', async () => {
    const { client, byName } = setup()

    const result = await byName.manage_automation.handler({ action: 'create', name: 'Welcome flow' })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('A trigger is required to create an automation')
  })

  test('create without basedOn posts the built trigger', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation.handler({ action: 'create', name: 'Welcome flow', type: 'contact-added', subscriberListId: 'list1' })

    expect(client.post).toHaveBeenCalledWith('/automations', { name: 'Welcome flow', trigger: { type: 'contact-added', subscriberListId: 'list1', segmentId: undefined } })
    expect(result.content[0].text).toContain('Created automation:')
  })

  test('create with basedOnName resolves the source and duplicates without a list override', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValueOnce({ items: [{ _id: 'source1' }] })
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation.handler({ action: 'create', name: 'Clone', basedOnName: 'Welcome flow' })

    expect(client.post).toHaveBeenCalledWith('/automations', { name: 'Clone', basedOn: 'source1' })
  })

  test('create with basedOnId and a subscriberListId override includes both', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation.handler({ action: 'create', name: 'Clone', basedOnId: 'source1', subscriberListId: 'list2' })

    expect(client.post).toHaveBeenCalledWith('/automations', { name: 'Clone', basedOn: 'source1', subscriberListId: 'list2' })
  })

  test('get resolves by name and shows full detail', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(async path => (path === '/automations' ? { items: [{ _id: 'auto1' }] } : baseAutomation))

    const result = await byName.manage_automation.handler({ action: 'get', automationName: 'Welcome flow' })
    expect(result.content[0].text).toContain('"Welcome flow" (id auto1)')
  })

  test('update_name renames by id', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ ...baseAutomation, name: 'Renamed' })

    const result = await byName.manage_automation.handler({ action: 'update_name', automationId: 'auto1', name: 'Renamed' })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1', { name: 'Renamed' })
    expect(result.content[0].text).toContain('Renamed automation:')
  })

  test('delete without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation.handler({ action: 'delete', automationId: 'auto1' })

    expect(client.del).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
    expect(result.content[0].text).toContain('"Welcome flow"')
  })

  test('delete with confirm true actually deletes', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)
    client.del.mockResolvedValue({})

    const result = await byName.manage_automation.handler({ action: 'delete', automationId: 'auto1', confirm: true })

    expect(client.del).toHaveBeenCalledWith('/automations/auto1', { confirm: 'true' })
    expect(result.content[0].text).toBe('Deleted the automation.')
  })
})

describe('manage_automation_trigger', () => {
  test('get shows the current trigger with its list name', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(async path => path === '/subscriber-lists/list1' ? { _id: 'list1', name: 'Newsletter' } : baseAutomation)

    const result = await byName.manage_automation_trigger.handler({ action: 'get', automationId: 'auto1' })
    expect(result.content[0].text).toBe('When a contact is added to list "Newsletter" (id list1).')
  })

  test('get falls back to the list id when the list cannot be read', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(async path => {
      if (path === '/subscriber-lists/list1') {
        throw new Error('Not found')
      }
      return baseAutomation
    })

    const result = await byName.manage_automation_trigger.handler({ action: 'get', automationId: 'auto1' })
    expect(result.content[0].text).toBe('When a contact is added to list list1.')
  })

  test('set without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_trigger.handler({ action: 'set', automationId: 'auto1', type: 'contact-added' })

    expect(client.patch).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('set applies directly on a draft automation and resolves list/segment names', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(async path => {
      if (path === '/subscriber-lists') {
        return { items: [{ _id: 'list1' }] }
      }
      if (path === '/segments') {
        return { items: [{ _id: 'seg1' }] }
      }
      return {}
    })
    client.patch.mockResolvedValue({ trigger: { type: 'enter-segment', subscriberListId: 'list1', segmentId: 'seg1' } })

    const result = await byName.manage_automation_trigger.handler({
      action: 'set',
      automationId: 'auto1',
      type: 'enter-segment',
      subscriberListName: 'Newsletter',
      segmentName: 'VIP',
      confirm: true
    })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/trigger', { type: 'enter-segment', subscriberListId: 'list1', segmentId: 'seg1' })
    expect(result.content[0].text).not.toContain('staged')
  })

  test('set forwards runOnce: false so a contact can re-enter the automation', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ trigger: { type: 'contact-added', runOnce: false } })

    await byName.manage_automation_trigger.handler({ action: 'set', automationId: 'auto1', type: 'contact-added', runOnce: false, confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/trigger', { type: 'contact-added', runOnce: false })
  })

  test('set on a contact-updated trigger includes property and from/to', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ trigger: { type: 'contact-updated' } })

    await byName.manage_automation_trigger.handler({
      action: 'set',
      automationId: 'auto1',
      type: 'contact-updated',
      property: 'plan',
      fromOperator: 'equals',
      fromValue: 'free',
      toOperator: 'equals',
      toValue: 'pro',
      confirm: true
    })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/trigger', {
      type: 'contact-updated',
      property: 'plan',
      from: { operator: 'equals', value: 'free' },
      to: { operator: 'equals', value: 'pro' }
    })
  })

  test('set on a time-based trigger includes schedule/time/dayOf/nthOf, and reports staging when the result carries a draftTrigger', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ trigger: { type: 'contact-added' }, draftTrigger: { type: 'time-based', schedule: 'weekly', dayOf: 'monday', time: '10:00' } })

    const result = await byName.manage_automation_trigger.handler({
      action: 'set',
      automationId: 'auto1',
      type: 'time-based',
      schedule: 'weekly',
      time: '10:00',
      dayOf: 'monday',
      nthOf: 2,
      confirm: true
    })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/trigger', { type: 'time-based', schedule: 'weekly', time: '10:00', dayOf: 'monday', nthOf: 2 })
    expect(result.content[0].text).toContain('staged as a draft change')
  })
})

describe('manage_automation_exit_criteria', () => {
  test('get shows the current exit criteria', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'get', automationId: 'auto1' })
    expect(result.content[0].text).toContain('No exit criteria')
  })

  test('clear without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'clear', automationId: 'auto1' })

    expect(client.patch).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('clear applies directly when the result has no draftExitCriteria', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ exitCriteria: { active: false } })

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'clear', automationId: 'auto1', confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/exit-criteria', { active: false })
    expect(result.content[0].text).toBe('Cleared the exit criteria.')
  })

  test('clear reports staging when the result carries a draftExitCriteria', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ draftExitCriteria: { active: false } })

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'clear', automationId: 'auto1', confirm: true })
    expect(result.content[0].text).toBe('Staged clearing the exit criteria (not live until merged).')
  })

  test('set without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'set', automationId: 'auto1' })

    expect(client.patch).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('set resolves a segment name and reports the applied criteria', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ items: [{ _id: 'seg1' }] })
    client.patch.mockResolvedValue({ exitCriteria: { active: true, segmentId: 'seg1' } })

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'set', automationId: 'auto1', segmentName: 'Unengaged', confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/exit-criteria', { active: true, segmentId: 'seg1' })
    expect(result.content[0].text).toContain('Set exit criteria:')
  })

  test('set exits on a specific email\'s open, not a segment', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ exitCriteria: { active: true, operator: 'is-opened', value: 'email1' } })

    await byName.manage_automation_exit_criteria.handler({ action: 'set', automationId: 'auto1', operator: 'is-opened', value: 'email1', confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/exit-criteria', { active: true, operator: 'is-opened', value: 'email1' })
  })

  test('set fills property "tags" for a has-tag exit criteria', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ exitCriteria: { active: true, property: 'tags', operator: 'has-tag', value: 'vip' } })

    await byName.manage_automation_exit_criteria.handler({ action: 'set', automationId: 'auto1', operator: 'has-tag', value: 'vip', confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/exit-criteria', { active: true, property: 'tags', operator: 'has-tag', value: 'vip' })
  })

  test('set reports staging when the result carries a draftExitCriteria', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ exitCriteria: { active: false }, draftExitCriteria: { active: true, excludeUnengaged: true } })

    const result = await byName.manage_automation_exit_criteria.handler({ action: 'set', automationId: 'auto1', excludeUnengaged: true, confirm: true })

    expect(result.content[0].text).toContain('staged as a draft change')
  })
})

describe('manage_automation_node', () => {
  test('add without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'complete' })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('add posts the node without a prevNodeId', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'complete', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'complete' })
  })

  test('add nodeType "condition" without prevNodeId is rejected instead of corrupting the sequence', async () => {
    const { client, byName } = setup()

    const result = await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'condition', operator: 'equals', property: 'plan', value: 'pro', confirm: true })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('prevNodeId is required')
  })

  test('add nodeType "branch" with inline condition fields is rejected instead of silently dropping them', async () => {
    const { client, byName } = setup()

    const result = await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'branch', operator: 'equals', property: 'plan', value: 'pro', confirm: true })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('have no effect when adding a branch')
  })

  test('add nodeType "branch" without any condition fields is unaffected by the guard', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'branch', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'branch' })
  })

  test('add nodeType "condition" with prevNodeId nests the criteria under condition, to append a new branch arm', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'condition', prevNodeId: 'branch1', operator: 'equals', property: 'plan', value: 'pro', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'condition', prevNodeId: 'branch1', condition: { property: 'plan', operator: 'equals', value: 'pro' } })
  })

  test('add with a prevNodeId and delay fields', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'delay', prevNodeId: 'n1', duration: 2, durationType: 'day', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'delay', duration: 2, durationType: 'day', prevNodeId: 'n1' })
  })

  test('add a filter-audience node, resolving a segment name', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ items: [{ _id: 'seg1' }] })
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'filter-audience', segmentName: 'VIP', operator: 'any', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'filter-audience', operator: 'any', segmentId: 'seg1' })
  })

  test('add a filter-audience node that checks a specific email\'s clicks, including the link', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'filter-audience', operator: 'is-clicked', value: 'email1', link: 'https://example.com', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'filter-audience', operator: 'is-clicked', value: 'email1', link: 'https://example.com' })
  })

  test('add a notify node, resolving a subscriber list name', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ items: [{ _id: 'list1' }] })
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'notify', subscriberListName: 'Newsletter', emails: ['a@example.com'], confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'notify', subscriberListId: 'list1', emails: ['a@example.com'] })
  })

  test('add a webhook node', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'webhook', url: 'https://example.com', method: 'POST', includeContactData: true, confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'webhook', url: 'https://example.com', method: 'POST', includeContactData: true })
  })

  test('update without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_node.handler({ action: 'update', automationId: 'auto1', nodeId: 'n1', duration: 5, durationType: 'day' })

    expect(client.put).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('update targets a node by id without requiring nodeType', async () => {
    const { client, byName } = setup()
    client.put.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'update', automationId: 'auto1', nodeId: 'n1', duration: 5, durationType: 'day', confirm: true })

    expect(client.put).toHaveBeenCalledWith('/automations/auto1/node/n1', { duration: 5, durationType: 'day' })
  })

  test('update stages a send-email node\'s content on an active automation, using the API\'s raw field names', async () => {
    const { client, byName } = setup()
    client.put.mockResolvedValue(baseAutomation)

    const feeds = [{ url: 'https://example.com/rss', feedType: 'rss-xml', variableName: 'news' }]
    await byName.manage_automation_node.handler({
      action: 'update',
      automationId: 'auto1',
      nodeId: 'n1',
      nodeType: 'send-email',
      subject: 'Welcome!',
      previewText: 'Glad to have you',
      bodyType: 'html',
      body: '<p>hi</p>',
      senderIdentityId: 'sender1',
      replyTo: 'reply@example.com',
      trackOpens: false,
      trackClicks: false,
      feeds,
      confirm: true
    })

    expect(client.put).toHaveBeenCalledWith('/automations/auto1/node/n1', {
      type: 'send-email',
      subject: 'Welcome!',
      previewText: 'Glad to have you',
      emailType: 'html',
      document: '<p>hi</p>',
      senderIdentity: 'sender1',
      replyTo: 'reply@example.com',
      trackOpens: false,
      trackClicks: false,
      feeds
    })
  })

  test('add does not forward email content fields (the API ignores them there anyway)', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'add', automationId: 'auto1', nodeType: 'send-email', subject: 'Should be ignored', confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/node', { type: 'send-email' })
  })

  test('update a branch\'s own sub-condition when condition: true', async () => {
    const { client, byName } = setup()
    client.put.mockResolvedValue(baseAutomation)

    await byName.manage_automation_node.handler({ action: 'update', automationId: 'auto1', nodeId: 'b1', condition: true, property: 'plan', operator: 'equals', value: 'pro', confirm: true })

    expect(client.put).toHaveBeenCalledWith('/automations/auto1/node/b1', { condition: { property: 'plan', operator: 'equals', value: 'pro' } })
  })

  test('delete without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_node.handler({ action: 'delete', automationId: 'auto1', nodeId: 'n1' })

    expect(client.del).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('delete removes a node by id', async () => {
    const { client, byName } = setup()
    client.del.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_node.handler({ action: 'delete', automationId: 'auto1', nodeId: 'n1', confirm: true })

    expect(client.del).toHaveBeenCalledWith('/automations/auto1/node/n1')
    expect(result.content[0].text).toContain('Deleted the step:')
  })

  test('delete on an active automation with a staged draft reports it as pending, not applied', async () => {
    const { client, byName } = setup()
    client.del.mockResolvedValue({ ...baseAutomation, status: 'active', draftSequence: [{ _id: 'n1', type: 'delay', pendingDeletion: true }] })

    const result = await byName.manage_automation_node.handler({ action: 'delete', automationId: 'auto1', nodeId: 'n1', confirm: true })

    expect(result.content[0].text).toContain('Flagged the step for deletion (staged in the draft - not applied until merge_automation_draft)')
    expect(result.content[0].text).toContain('[PENDING DELETION')
  })

  test('restore undoes a pending deletion', async () => {
    const { client, byName } = setup()
    client.put.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_node.handler({ action: 'restore', automationId: 'auto1', nodeId: 'n1' })

    expect(client.put).toHaveBeenCalledWith('/automations/auto1/node/n1', { pendingDeletion: false, emailDeleted: false })
    expect(result.content[0].text).toContain('Restored the step (undid the pending deletion):')
  })
})

describe('manage_automation_email_content', () => {
  test('list shows each email with the step that sends it', async () => {
    const { client, byName } = setup()
    const automation = {
      ...baseAutomation,
      sequence: [{ _id: 'n1', type: 'send-email', emailId: 'e1' }],
      draftSequence: [{ _id: 'n1', type: 'send-email', emailId: 'e1' }, { _id: 'n2', type: 'send-email', emailId: 'e2' }]
    }
    client.get.mockImplementation(path => Promise.resolve(path.endsWith('/email')
      ? { count: 4, items: [{ _id: 'e1', subject: 'Welcome' }, { _id: 'e2', subject: 'Follow up' }, { _id: 'e3' }] }
      : automation))

    const result = await byName.manage_automation_email_content.handler({ action: 'list', automationId: 'auto1' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email', { limit: 30 })
    expect(result.content[0].text).toContain('4 email(s):')
    expect(result.content[0].text).toContain('- "Welcome" (emailId e1) - Step 1: Send email (emailId e1)')
    expect(result.content[0].text).toContain('- "Follow up" (emailId e2) - Step 2: Send email (emailId e2) (draft only, not live yet)')
    expect(result.content[0].text).toContain('- "(no subject yet)" (emailId e3) - not used by any step')
    expect(result.content[0].text).toContain('(more not shown)')
  })

  test('list reports when the automation has no emails', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(path => Promise.resolve(path.endsWith('/email') ? { count: 0, items: [] } : baseAutomation))

    const result = await byName.manage_automation_email_content.handler({ action: 'list', automationId: 'auto1' })

    expect(result.content[0].text).toBe('This automation has no emails yet.')
  })

  test('list omits the "more not shown" note when every email was returned', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(path => Promise.resolve(path.endsWith('/email') ? { count: 1, items: [{ _id: 'e1', subject: 'Welcome' }] } : baseAutomation))

    const result = await byName.manage_automation_email_content.handler({ action: 'list', automationId: 'auto1' })

    expect(result.content[0].text).not.toContain('more not shown')
  })

  test('get and update require emailId', async () => {
    const { client, byName } = setup()

    const result = await byName.manage_automation_email_content.handler({ action: 'get', automationId: 'auto1' })

    expect(client.get).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('emailId is required - use list_automation_emails')
  })

  test('get formats a chamaileon email without a body dump', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ _id: 'email1', subject: 'Welcome', previewText: 'Hi there' })

    const result = await byName.manage_automation_email_content.handler({ action: 'get', automationId: 'auto1', emailId: 'email1' })
    expect(result.content[0].text).toBe('"Welcome" (id email1)\nPreview text: Hi there\nType: chamaileon\nOpen tracking: on\nClick tracking: on')
  })

  test('get shows open/click tracking turned off', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ _id: 'email1', subject: 'Welcome', previewText: 'Hi there', trackOpens: false, trackClicks: false })

    const result = await byName.manage_automation_email_content.handler({ action: 'get', automationId: 'auto1', emailId: 'email1' })
    expect(result.content[0].text).toContain('Open tracking: off\nClick tracking: off')
  })

  test('get saves the visual editor document to chamaileonJsonOutputPath', async () => {
    const { client, byName } = setup()
    const document = { body: { children: [] } }
    client.get.mockResolvedValue({ _id: 'email1', subject: 'Welcome', document })
    const outputPath = path.join(os.tmpdir(), `automation-email-export-${Date.now()}.json`)

    const result = await byName.manage_automation_email_content.handler({ action: 'get', automationId: 'auto1', emailId: 'email1', chamaileonJsonOutputPath: outputPath })
    expect(result.content[0].text).toBe(`"Welcome" (id email1)\nPreview text: (none)\nType: chamaileon\nOpen tracking: on\nClick tracking: on\nSaved the Chamaileon JSON to: ${outputPath}`)
    expect(JSON.parse(await fs.readFile(outputPath, 'utf8'))).toEqual(document)
    await fs.rm(outputPath)
  })

  test('get formats an html/text email including the body', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ _id: 'email1', subject: '', previewText: '', type: 'text', document: 'Hello!' })

    const result = await byName.manage_automation_email_content.handler({ action: 'get', automationId: 'auto1', emailId: 'email1' })
    expect(result.content[0].text).toContain('(no subject yet)')
    expect(result.content[0].text).toContain('Body:\nHello!')
  })

  test('get lists configured feeds', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ _id: 'email1', subject: 'Digest', type: 'html', document: 'body', feeds: [{ url: 'https://example.com/rss', feedType: 'rss-xml', variableName: 'news' }] })

    const result = await byName.manage_automation_email_content.handler({ action: 'get', automationId: 'auto1', emailId: 'email1' })
    expect(result.content[0].text).toContain('Feeds: news (rss-xml, https://example.com/rss)')
  })

  test('update without confirm previews and does not call the API', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_email_content.handler({ action: 'update', automationId: 'auto1', emailId: 'email1', subject: 'New subject' })

    expect(client.patch).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('requires confirmation')
  })

  test('update sends every provided field', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ _id: 'email1', automationId: 'auto1', subject: 'New subject' })

    await byName.manage_automation_email_content.handler({
      action: 'update',
      automationId: 'auto1',
      emailId: 'email1',
      subject: 'New subject',
      previewText: 'Preview',
      bodyType: 'html',
      body: '<p>hi</p>',
      senderIdentityId: 'sender1',
      replyTo: 'reply@example.com',
      trackOpens: false,
      trackClicks: false,
      confirm: true
    })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/email/email1', {
      subject: 'New subject',
      previewText: 'Preview',
      type: 'html',
      document: '<p>hi</p>',
      senderIdentity: 'sender1',
      replyTo: 'reply@example.com',
      trackOpens: false,
      trackClicks: false
    })
  })

  test('update sends feeds', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ _id: 'email1', automationId: 'auto1' })

    const feeds = [{ url: 'https://example.com/rss', feedType: 'rss-xml', variableName: 'news' }]
    await byName.manage_automation_email_content.handler({ action: 'update', automationId: 'auto1', emailId: 'email1', feeds, confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/email/email1', { feeds })
  })

  test('update reports staging when the result is a staged automation rather than the email document', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ ...baseAutomation, status: 'active', draftSequence: [{ _id: 'n1', type: 'send-email', emailId: 'email1', draftData: { subject: 'New subject' } }] })

    const result = await byName.manage_automation_email_content.handler({ action: 'update', automationId: 'auto1', emailId: 'email1', subject: 'New subject', confirm: true })

    expect(result.content[0].text).toContain('Staged the email content change (not live until merged)')
  })

  test('update preview warns about a missing unsubscribe link before anything is applied', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ _id: 'auto1', name: 'Onboarding', status: 'live', nodes: [] })
    const args = { action: 'update', automationId: 'auto1', emailId: 'email1' }

    const missing = await byName.manage_automation_email_content.handler({ ...args, chamaileonJson: JSON.stringify({ body: { children: [] } }) })
    const present = await byName.manage_automation_email_content.handler({ ...args, chamaileonJson: JSON.stringify({ body: { attrs: { text: '{{unsubscribeLink}}' } } }) })

    expect(missing.content[0].text).toContain('Not yet applied')
    expect(missing.content[0].text).toContain('Warning: this design has no {{unsubscribeLink}}')
    expect(present.content[0].text).toContain('Not yet applied')
    expect(present.content[0].text).not.toContain('Warning')
    expect(client.patch).not.toHaveBeenCalled()
  })

  test('update warns when an uploaded Chamaileon JSON has no unsubscribe link, whether live or staged', async () => {
    const { client, byName } = setup()
    const args = { action: 'update', automationId: 'auto1', emailId: 'email1', chamaileonJson: JSON.stringify({ body: { children: [] } }), confirm: true }
    client.patch.mockResolvedValueOnce({ _id: 'email1', automationId: 'auto1', subject: 'Welcome' })

    const live = await byName.manage_automation_email_content.handler(args)
    expect(live.content[0].text).toContain('Warning: this design has no {{unsubscribeLink}}')

    client.patch.mockResolvedValueOnce({ _id: 'auto1', name: 'Onboarding', status: 'live', nodes: [] })
    const staged = await byName.manage_automation_email_content.handler(args)
    expect(staged.content[0].text).toContain('Staged the email content change')
    expect(staged.content[0].text).toContain('Warning: this design has no {{unsubscribeLink}}')
  })

  test('update uploads a Chamaileon JSON as the visual editor document', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ _id: 'email1', automationId: 'auto1', subject: 'Welcome' })

    await byName.manage_automation_email_content.handler({ action: 'update', automationId: 'auto1', emailId: 'email1', chamaileonJson: JSON.stringify({ body: { children: [] } }), confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/email/email1', { type: 'chamaileon', document: expect.objectContaining({ body: expect.objectContaining({ type: 'body', children: [] }) }) })
  })

  test('update omits fields that were not given', async () => {
    const { client, byName } = setup()
    client.patch.mockResolvedValue({ _id: 'email1', automationId: 'auto1', subject: 'Welcome' })

    await byName.manage_automation_email_content.handler({ action: 'update', automationId: 'auto1', emailId: 'email1', subject: 'Welcome', confirm: true })

    expect(client.patch).toHaveBeenCalledWith('/automations/auto1/email/email1', { subject: 'Welcome' })
  })
})

describe('manage_automation_running_contacts', () => {
  test('counts reports nothing running when there are no entries', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({})

    const result = await byName.manage_automation_running_contacts.handler({ action: 'counts', automationId: 'auto1' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/running-nodes')
    expect(result.content[0].text).toBe('No contacts are currently running or waiting in this automation.')
  })

  test('counts names each step by position and what it does', async () => {
    const { client, byName } = setup()
    const sequence = [
      { _id: 'n1', type: 'delay', duration: 2, durationType: 'day' },
      { _id: 'b1', type: 'branch', branches: [{ _id: 'arm1', condition: {}, sequence: [{ _id: 'n2', type: 'send-email', emailId: 'e1' }] }] }
    ]
    client.get.mockImplementation(path => Promise.resolve(path.endsWith('/running-nodes')
      ? { n1: 3, n2: 1, gone: 2, undefined: 4 }
      : { ...baseAutomation, sequence }))

    const result = await byName.manage_automation_running_contacts.handler({ action: 'counts', automationId: 'auto1' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1')
    expect(result.content[0].text).toContain('- Step 1: Wait 2 day(s) (nodeId n1): 3 contact(s)')
    expect(result.content[0].text).toContain('- Step 2 > Branch 1 > Step 1: Send email (emailId e1) (nodeId n2): 1 contact(s)')
    expect(result.content[0].text).toContain('- Step no longer in the live sequence (nodeId gone): 2 contact(s)')
    expect(result.content[0].text).toContain('- Trigger, not at a step yet (nodeId "trigger"): 4 contact(s)')
  })

  test('list requires nodeId', async () => {
    const { client, byName } = setup()

    const result = await byName.manage_automation_running_contacts.handler({ action: 'list', automationId: 'auto1' })

    expect(client.get).not.toHaveBeenCalledWith(expect.stringContaining('/running-nodes/'), expect.anything())
    expect(result.content[0].text).toContain('nodeId is required')
  })

  test('list reports when nothing is at that step', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 0, items: [] })

    const result = await byName.manage_automation_running_contacts.handler({ action: 'list', automationId: 'auto1', nodeId: 'n1' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/running-nodes/n1', { limit: undefined, skip: undefined })
    expect(result.content[0].text).toBe('No contacts are currently at this step.')
  })

  test('list shows each contact with status, and notes when more exist', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 2, items: [{ contactId: { email: 'a@example.com' }, status: 'running' }] })

    const result = await byName.manage_automation_running_contacts.handler({ action: 'list', automationId: 'auto1', nodeId: 'trigger', limit: 1 })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/running-nodes/trigger', { limit: 1, skip: undefined })
    expect(result.content[0].text).toContain('a@example.com (running)')
    expect(result.content[0].text).toContain('more not shown')
  })

  test('list shows when a waiting contact continues', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ contactId: { email: 'a@example.com' }, status: 'paused', pauseUntil: '2026-10-01T09:00:00.000Z' }] })

    const result = await byName.manage_automation_running_contacts.handler({ action: 'list', automationId: 'auto1', nodeId: 'n1' })

    expect(result.content[0].text).toContain('a@example.com (waiting until 2026-10-01T09:00:00.000Z)')
  })

  test('list falls back to the raw contactId when not populated', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ contactId: 'contact1', status: 'paused' }] })

    const result = await byName.manage_automation_running_contacts.handler({ action: 'list', automationId: 'auto1', nodeId: 'n1' })

    expect(result.content[0].text).toContain('contact1 (paused)')
  })
})

describe('manage_automation_running_contacts exclude', () => {
  test('asks for emails when none are given', async () => {
    const { client, byName } = setup()

    const result = await byName.manage_automation_running_contacts.handler({ action: 'exclude', automationId: 'auto1', emails: [] })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toBe('emails is required - the contact email addresses to remove from this automation.')
  })

  test('previews without changing anything when not confirmed', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const result = await byName.manage_automation_running_contacts.handler({ action: 'exclude', automationId: 'auto1', emails: ['a@example.com'] })

    expect(client.post).not.toHaveBeenCalled()
    expect(result.content[0].text).toBe('Not yet applied - this would stop the running/waiting runs of a@example.com in automation "Welcome flow" (id auto1). They get no further steps and this cannot be undone. Call again with confirm: true once the user has agreed.')
  })

  test('excludes the contacts once confirmed', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue({ excluded: 2 })

    const result = await byName.manage_automation_running_contacts.handler({ action: 'exclude', automationId: 'auto1', emails: ['a@example.com', 'b@example.com'], confirm: true })

    expect(client.post).toHaveBeenCalledWith('/automations/auto1/exclude-contacts', { emails: ['a@example.com', 'b@example.com'] })
    expect(result.content[0].text).toBe('Removed 2 running/waiting run(s) from the automation.')
  })

  test('reports when none of the contacts were running', async () => {
    const { client, byName } = setup()
    client.post.mockResolvedValue({ excluded: 0 })

    const result = await byName.manage_automation_running_contacts.handler({ action: 'exclude', automationId: 'auto1', emails: ['a@example.com'], confirm: true })

    expect(result.content[0].text).toBe('None of these contacts are currently running or waiting in this automation - nothing changed.')
  })
})

describe('get_automation_stats', () => {
  const zeroStats = { opens: 0, clicks: 0, uniqueOpens: 0, uniqueClicks: 0, sent: 0, failed: 0, bounce: 0, complaint: 0 }

  test('overview shows contact counts, totals and per-email stats with their step', async () => {
    const { client, byName } = setup()
    const automation = { ...baseAutomation, status: 'active', sequence: [{ _id: 'n1', type: 'send-email', emailId: 'e1' }] }
    client.get.mockImplementation(path => Promise.resolve(path.endsWith('/recipients')
      ? { count: path.includes('/e1/') ? 2 : 0 }
      : path.endsWith('/stats')
        ? {
            contacts: { total: 10, active: 4, completed: 5, error: 1 },
            totals: { opens: 6, clicks: 2, uniqueOpens: 5, uniqueClicks: 2, sent: 8, failed: 1, bounce: 1, complaint: 0 },
            emails: [{ emailId: 'e1', subject: 'Welcome', opens: 6, clicks: 2, uniqueOpens: 5, uniqueClicks: 2, sent: 8, failed: 1, bounce: 1, complaint: 0 }, { emailId: 'e9', ...zeroStats }]
          }
        : automation))

    const result = await byName.get_automation_stats.handler({ automationId: 'auto1', from: '2026-01-01', to: '2026-02-01' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/stats', { from: '2026-01-01', to: '2026-02-01' })
    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email/e1/recipients', { filter: { validationFailed: true }, limit: 1 })
    const text = result.content[0].text
    expect(text).toContain('"Welcome flow" (id auto1) - status: active')
    expect(text).toContain('Contacts: 10 total - 4 active (running or waiting), 5 completed (including contacts removed with exclude_automation_contacts), 1 errored')
    expect(text).toContain('All emails: 8 sent, 1 failed, 6 opens (5 unique), 2 clicks (2 unique), 1 bounced, 0 complaints, 2 skipped by SES validation')
    expect(text).toContain('- "Welcome" (emailId e1, Step 1: Send email (emailId e1)): 8 sent, 1 failed, 6 opens (5 unique), 2 clicks (2 unique), 1 bounced, 0 complaints, 2 skipped by SES validation')
    expect(text).toContain('- "(no subject yet)" (emailId e9, not used by any step): 0 sent')
  })

  test('overview notes when the automation has no emails', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(path => Promise.resolve(path.endsWith('/stats')
      ? { contacts: { total: 0, active: 0, completed: 0, error: 0 }, totals: zeroStats, emails: [] }
      : baseAutomation))

    const result = await byName.get_automation_stats.handler({ automationId: 'auto1' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/stats', {})
    expect(result.content[0].text).toContain('No emails in this automation yet.')
  })

  test('email and recipients require emailId', async () => {
    const { client, byName } = setup()

    const result = await byName.get_automation_email_recipients.handler({ automationId: 'auto1' })

    expect(client.get).not.toHaveBeenCalled()
    expect(result.content[0].text).toContain('emailId is required - use get_automation_stats')
  })

  test('email returns a per-interval breakdown when an interval and metric are given', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ interval: 'daily', metric: 'unsubscribe', timeZone: 'UTC', from: '2026-09-01T00:00:00.000Z', to: '2026-09-30T23:59:59.999Z', buckets: [{ period: '2026-09-30', count: 2 }] })

    const result = await byName.get_automation_email_stats.handler({ automationId: 'auto1', emailId: 'e1', interval: 'daily', metric: 'unsubscribe', from: '2026-09-01', to: '2026-09-30' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email/e1/stats', { from: '2026-09-01', to: '2026-09-30', interval: 'daily', metric: 'unsubscribe', timeZone: undefined })
    expect(result.content[0].text).toBe('emailId e1 - daily "unsubscribe" from 2026-09-01 to 2026-09-30 (UTC):\n2026-09-30: 2\nPeriods not listed had 0.')
  })

  test('email returns the stats for one email', async () => {
    const { client, byName } = setup()
    client.get.mockImplementation(async path => path.endsWith('/recipients') ? { count: 1 } : { ...zeroStats, sent: 3 })

    const result = await byName.get_automation_email_stats.handler({ automationId: 'auto1', emailId: 'e1', from: '2026-01-01' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email/e1/stats', { from: '2026-01-01' })
    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email/e1/recipients', { filter: { validationFailed: true }, limit: 1 })
    expect(result.content[0].text).toBe('Stats for emailId e1: 3 sent, 0 failed, 0 opens (0 unique), 0 clicks (0 unique), 0 bounced, 0 complaints, 1 skipped by SES validation')
  })

  test('recipients passes filters and paginates', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({
      count: 3,
      items: [
        { email: 'a@example.com', status: 'sent', sentAt: '2026-01-01T00:00:00.000Z', opens: 2, clicks: 1, unsubscribed: true },
        { email: 'b@example.com', status: 'failed' }
      ]
    })

    const result = await byName.get_automation_email_recipients.handler({ automationId: 'auto1', emailId: 'e1', opened: false, validationFailed: true, status: 'sent', limit: 2 })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email/e1/recipients', { limit: 2, skip: undefined, filter: { status: 'sent', opened: false, validationFailed: true } })
    const text = result.content[0].text
    expect(text).toContain('3 recipient(s) total, showing 2 (1 more - pass skip=2 for the next page)')
    expect(text).toContain('a@example.com - sent at 2026-01-01T00:00:00.000Z, 2 opens, 1 clicks (unsubscribed)')
    expect(text).toContain('b@example.com - failed, 0 opens, 0 clicks')
  })

  test('recipients without filters sends no filter and shows no "more" note on the last page', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 1, items: [{ email: 'a@example.com', status: 'sent', opens: 0, clicks: 0 }] })

    const result = await byName.get_automation_email_recipients.handler({ automationId: 'auto1', emailId: 'e1' })

    expect(client.get).toHaveBeenCalledWith('/automations/auto1/email/e1/recipients', { limit: undefined, skip: undefined })
    expect(result.content[0].text).not.toContain('more')
  })

  test('recipients reports when nobody matches', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue({ count: 0, items: [] })

    const result = await byName.get_automation_email_recipients.handler({ automationId: 'auto1', emailId: 'e1', clicked: true })

    expect(result.content[0].text).toBe('No recipients match.')
  })
})

describe('lifecycle tools', () => {
  const cases = [
    ['activate_automation', '/activate', 'Activated automation'],
    ['merge_automation_draft', '/merge-draft', 'Merged the staged draft into the live automation'],
    ['discard_automation_draft', '/discard-draft', 'Discarded the staged draft'],
    ['pause_automation', '/pause', 'Paused automation'],
    ['resume_automation', '/resume', 'Resumed automation']
  ]

  test.each(cases)('%s previews without confirm and applies the API call once confirmed', async (toolName, path, pastTense) => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)

    const preview = await byName[toolName].handler({ automationId: 'auto1' })
    expect(client.post).not.toHaveBeenCalled()
    expect(preview.content[0].text).toContain('requires confirmation')

    client.post.mockResolvedValue({ ...baseAutomation, status: 'active' })
    const applied = await byName[toolName].handler({ automationId: 'auto1', confirm: true })
    expect(client.post).toHaveBeenCalledWith(`/automations/auto1${path}`, { confirm: true })
    expect(applied.content[0].text).toContain(pastTense)
  })

  test('activate_automation reports validation failure without claiming success', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)
    client.post.mockResolvedValue({ hasErrors: true, ...baseAutomation })

    const result = await byName.activate_automation.handler({ automationId: 'auto1', confirm: true })
    expect(result.content[0].text).toContain('Validation failed - nothing was changed')
  })

  test('merge_automation_draft warns when some running contacts failed to update', async () => {
    const { client, byName } = setup()
    client.get.mockResolvedValue(baseAutomation)
    client.post.mockResolvedValue({ ...baseAutomation, status: 'active', runningAutomationUpdateFailures: 2 })

    const result = await byName.merge_automation_draft.handler({ automationId: 'auto1', confirm: true })
    expect(result.content[0].text).toContain('Warning: 2 contact(s) already in this automation failed to update')
  })
})
