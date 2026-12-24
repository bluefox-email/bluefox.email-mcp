import { z } from 'zod'
import { textResult, ResolveError } from '../helpers/errors.js'
import { splitTool } from './splitTool.js'

export function createSuppressionListTools ({ client }) {
  return [
    ...splitTool({
      inputSchema: {
        email: z.string().optional().describe('add - required. remove - used to look the entry up if entryId is not already known.'),
        reason: z.string().optional().describe('Free-text note, e.g. "customer complaint". Optional.'),
        entryId: z.string().optional().describe('The entry\'s id, if already known.')
      },
      handler: async (args) => {
        if (args.action === 'list') {
          const list = await client.get('/suppression-list', { limit: 30 })
          if (list.count === 0) {
            return textResult('The suppression list is empty.')
          }
          const summary = list.items.map(entry => entry.reason ? `${entry.email} (${entry.reason})` : entry.email).join(', ')
          return textResult(`${list.count} entr(y/ies): ${summary}${list.count > list.items.length ? ' (more not shown)' : ''}.`)
        }

        if (args.action === 'add') {
          const result = await client.post('/suppression-list', { email: args.email, reason: args.reason })
          return textResult(`Added ${result.email} to the suppression list.`)
        }

        let entryId = args.entryId
        if (!entryId) {
          if (!args.email) {
            throw new ResolveError('Either an entryId or an email is required to remove a suppression list entry.')
          }
          const list = await client.get('/suppression-list', { filter: { email: args.email }, limit: 2 })
          if (!list.items.length) {
            throw new ResolveError(`"${args.email}" is not on the suppression list.`)
          }
          entryId = list.items[0]._id
        }

        await client.del(`/suppression-list/${entryId}`)
        return textResult('Removed the entry from the suppression list.')
      }
    }, [
      {
        name: 'list_suppression_list',
        title: 'List the project suppression list',
        description: 'Lists the emails on this project\'s own suppression list, with the reason for each. Emails on it get no sends from this project. This is separate from the account-wide bounce/complaint suppression list, which is auto-managed and has no public API.',
        fixed: { action: 'list' }
      },
      {
        name: 'add_to_suppression_list',
        title: 'Add an email to the suppression list',
        description: 'Adds an email to this project\'s own suppression list, which blocks all future sends to it from this project (campaigns, transactional/triggered sends, and new subscriptions).',
        fixed: { action: 'add' },
        required: ['email'],
        params: { email: 'The email to suppress.', reason: true }
      },
      {
        name: 'remove_from_suppression_list',
        title: 'Remove an email from the suppression list',
        description: 'Removes an email from this project\'s own suppression list, so it can be sent to again.',
        fixed: { action: 'remove' },
        params: { entryId: true, email: 'Used to look the entry up if entryId is not already known.' }
      }
    ])
  ]
}
