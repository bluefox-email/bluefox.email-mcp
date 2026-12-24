import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { splitTool } from './splitTool.js'

export function createContactFieldsAndTagsTools ({ client, resolveIdOrRequired }) {
  return [
    ...splitTool({
      inputSchema: {
        fieldName: z.string().optional().describe('field create/delete - reserved names (email, tags, status, etc.) are rejected, and the name is auto-normalized (lowercased/camelCased, special characters stripped).'),
        fieldType: z.enum(['string', 'number', 'boolean', 'date']).optional(),
        tagId: z.string().optional().describe('The tag\'s id, if already known.'),
        currentTagValue: z.string().optional().describe('The tag\'s current value, looked up automatically. Provide this if you do not already have the id.'),
        tagValue: z.string().optional().describe('tag create - the value to create; tag update - the new value to set. Stored lowercased; must be unique (case-insensitive).')
      },
      handler: async (args) => {
        if (args.resource === 'field') {
          return handleField(client, args)
        }
        return handleTag(client, resolveIdOrRequired, args)
      }
    }, [
      {
        name: 'list_contact_fields',
        title: 'List custom contact fields',
        description: 'Lists the project\'s custom contact field definitions (name and type). A custom field\'s value is set/read as a flat top-level key on a contact matching its name.',
        fixed: { resource: 'field', action: 'list' }
      },
      {
        name: 'create_contact_field',
        title: 'Create a custom contact field',
        description: 'Adds a custom contact field definition to the project. A contact value under a name that isn\'t registered as a field is silently dropped when saving a contact. Fields cannot be renamed later.',
        fixed: { resource: 'field', action: 'create' },
        required: ['fieldName', 'fieldType'],
        params: { fieldName: 'Reserved names (email, tags, status, etc.) are rejected, and the name is auto-normalized (lowercased/camelCased, special characters stripped).', fieldType: true }
      },
      {
        name: 'delete_contact_field',
        title: 'Delete a custom contact field',
        description: 'Removes a custom contact field definition. Every contact loses its value under that name.',
        fixed: { resource: 'field', action: 'delete' },
        required: ['fieldName'],
        params: { fieldName: 'The field to delete.' }
      },
      {
        name: 'list_contact_tags',
        title: 'List contact tags',
        description: 'Lists the project\'s contact tag definitions.',
        fixed: { resource: 'tag', action: 'list' }
      },
      {
        name: 'create_contact_tag',
        title: 'Create a contact tag',
        description: 'Adds a contact tag definition to the project.',
        fixed: { resource: 'tag', action: 'create' },
        required: ['tagValue'],
        params: { tagValue: 'The tag to create. Stored lowercased; must be unique (case-insensitive).' }
      },
      {
        name: 'rename_contact_tag',
        title: 'Rename a contact tag',
        description: 'Renames a contact tag definition.',
        fixed: { resource: 'tag', action: 'update' },
        required: ['tagValue'],
        params: { tagId: true, currentTagValue: true, tagValue: 'The new value. Stored lowercased; must be unique (case-insensitive).' }
      },
      {
        name: 'delete_contact_tag',
        title: 'Delete a contact tag',
        description: 'Removes a contact tag definition. Every contact that had the tag is untagged.',
        fixed: { resource: 'tag', action: 'delete' },
        params: { tagId: true, currentTagValue: true }
      }
    ])
  ]
}

async function handleField (client, args) {
  if (args.action === 'list') {
    const list = await client.get('/contacts/fields')
    if (list.count === 0) {
      return textResult('No custom contact fields are defined yet.')
    }
    const summary = list.items.map(f => `${f.name} (${f.type})`).join(', ')
    return textResult(`${list.count} custom field(s): ${summary}.`)
  }
  if (args.action === 'create') {
    const result = await client.post('/contacts/fields', { name: args.fieldName, type: args.fieldType })
    return textResult(`Created custom field "${result.name}" (${result.type}).`)
  }
  await client.del(`/contacts/fields/${args.fieldName}`)
  return textResult(`Deleted custom field "${args.fieldName}".`)
}

async function handleTag (client, resolveIdOrRequired, args) {
  if (args.action === 'list') {
    const list = await client.get('/contacts/tags', { limit: 30 })
    if (list.count === 0) {
      return textResult('No contact tags are defined yet.')
    }
    const summary = list.items.map(tag => tag.value).join(', ')
    return textResult(`${list.count} tag(s): ${summary}.`)
  }
  if (args.action === 'create') {
    const result = await client.post('/contacts/tags', { value: args.tagValue })
    return textResult(`Created tag "${result.value}".`)
  }

  const tagId = await resolveIdOrRequired({
    id: args.tagId,
    name: args.currentTagValue,
    resourcePath: '/contacts/tags',
    filterField: 'value',
    label: 'tag'
  })
  if (args.action === 'update') {
    const result = await client.patch(`/contacts/tags/${tagId}`, { value: args.tagValue })
    return textResult(`Updated tag - it's now "${result.value}".`)
  }
  await client.del(`/contacts/tags/${tagId}`)
  return textResult('Deleted the tag, and removed it from every contact that had it.')
}
