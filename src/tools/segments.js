import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { groupsSchema } from './segmentGroupsSchema.js'
import { splitTool } from './splitTool.js'

export function formatCondition (condition) {
  const category = condition.category === 'engagement' ? '[engagement] ' : ''
  const property = condition.property ? `${condition.property} ` : ''
  const operator = condition.operator || 'any'
  const value = condition.value !== undefined ? ` ${JSON.stringify(condition.value)}` : ''
  return `${category}${property}${operator}${value}`
}

function formatSegmentDetail (segment) {
  const lines = [`"${segment.name}" (id ${segment._id})`]
  if (!segment.groups.length) {
    lines.push('No groups defined - matches nobody.')
    return lines.join('\n')
  }
  segment.groups.forEach((group, index) => {
    const conditions = group.conditions.map(formatCondition).join(' AND ')
    lines.push(`Group ${index + 1} (OR): ${conditions || '(no conditions - matches everyone)'}`)
  })
  return lines.join('\n')
}

export function createSegmentTools ({ client, resolveIdOrRequired }) {
  const segment = {
    segmentId: true,
    segmentName: 'The segment, by name - looked up automatically. Provide this if you do not already have the id.'
  }
  return splitTool({
    inputSchema: {
      segmentId: z.string().optional(),
      segmentName: z.string().optional(),
      name: z.string().optional(),
      groups: groupsSchema.optional()
    },
    handler: async (args) => {
      if (args.action === 'list') {
        const list = await client.get('/segments', { limit: 30 })
        if (list.count === 0) {
          return textResult('No segments are defined yet.')
        }
        const names = list.items.map(segment => segment.name).join(', ')
        return textResult(`${list.count} segment(s): ${names}${list.count > list.items.length ? ' (more not shown)' : ''}.`)
      }

      if (args.action === 'create') {
        const result = await client.post('/segments', { name: args.name, groups: args.groups })
        return textResult(`Created segment:\n${formatSegmentDetail(result)}`)
      }

      const id = await resolveIdOrRequired({
        id: args.segmentId,
        name: args.segmentName,
        resourcePath: '/segments',
        filterField: 'name',
        label: 'segment'
      })

      if (args.action === 'get') {
        const segment = await client.get(`/segments/${id}`)
        return textResult(formatSegmentDetail(segment))
      }

      if (args.action === 'update') {
        const body = {}
        if (args.name) {
          body.name = args.name
        }
        if (args.groups) {
          body.groups = args.groups
        }
        const result = await client.patch(`/segments/${id}`, body)
        return textResult(`Updated segment:\n${formatSegmentDetail(result)}`)
      }

      await client.del(`/segments/${id}`)
      return textResult('Deleted the segment.')
    }
  }, [
    {
      name: 'list_segments',
      title: 'List segments',
      description: 'Lists the project\'s segments by name. Segments narrow a subscriber list down by contact properties or engagement history, for use on campaigns (segmentId/segmentName) or as the project\'s "unengaged" definition.',
      fixed: { action: 'list' }
    },
    {
      name: 'get_segment',
      title: 'Get segment',
      description: 'Shows one segment\'s groups and conditions (groups are OR-ed, conditions inside a group are AND-ed).',
      fixed: { action: 'get' },
      params: segment
    },
    {
      name: 'create_segment',
      title: 'Create segment',
      description: 'Creates a segment that narrows a subscriber list down by contact properties or engagement history, for use on campaigns or as the project\'s "unengaged" definition.',
      fixed: { action: 'create' },
      required: ['name', 'groups'],
      params: { name: 'The new segment\'s name. Required.', groups: 'Required. The conditions that decide who is in the segment.' }
    },
    {
      name: 'update_segment',
      title: 'Update segment',
      description: 'Renames a segment and/or replaces its whole condition set.',
      fixed: { action: 'update' },
      params: { ...segment, name: 'New name.', groups: 'Replaces the whole condition set.' }
    },
    {
      name: 'delete_segment',
      title: 'Delete segment',
      description: 'Deletes a segment. Fails while a campaign or automation still uses it.',
      fixed: { action: 'delete' },
      params: segment
    }
  ])
}
