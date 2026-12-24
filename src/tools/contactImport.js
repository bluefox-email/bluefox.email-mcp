import { z } from 'zod'
import { textResult } from '../helpers/errors.js'

const MAX_FAILURES_SHOWN = 10
const IMPORT_BATCH_SIZE = 1000

export function createContactImportTools ({ client, resolveIdOptional }) {
  return [
    {
      name: 'import_contacts',
      config: {
        title: 'Bulk import contacts',
        description: 'Creates (or subscribes) many contacts at once; a failure on one row does not stop the rest. Pass a subscriber list to add every imported contact to it as active (or with the given status) - like the app\'s CSV import, this skips double opt-in and sends no verification email, so only import people who already agreed to your emails - confirm that with the user first. To bring contacts over from another tool as they were there, give each row a status - the same words the app\'s CSV import understands (e.g. "subscribed", "pending", "unsubscribed", "cleaned", "bounce", "complaint"). Bounce/complaint contacts are added as unsubscribed and put on the project suppression list. A contact already on the list gets the row\'s status like in the app, except it is never set back to active, so import cannot be used to resubscribe anyone. When importing to a list, always ask the user whether the list\'s automations should start for the new contacts and pass triggerAutomations - never choose it yourself. Prefer this over add_list_subscriber for many contacts, since that sends a verification email to each one on a double opt-in list. Omit the list to just create bare contacts.',
        inputSchema: {
          contacts: z.array(z.object({
            email: z.string(),
            name: z.string().optional(),
            tags: z.array(z.string()).optional(),
            customFields: z.record(z.any()).optional(),
            status: z.string().optional().describe('Status on the list for this row, overriding the top-level status. Only used with a list.')
          })).describe('The rows to import.'),
          subscriberListId: z.string().optional(),
          subscriberListName: z.string().optional().describe('The list to subscribe every imported contact to, by name - looked up automatically. Omit both this and subscriberListId to just create contacts without subscribing them to any list.'),
          status: z.string().optional().describe('Default status on the list for rows without their own. Defaults to "active". Only used with a list.'),
          triggerAutomations: z.boolean().optional().describe('Required when importing to a list: whether the list\'s automations start for the newly added active contacts. Ask the user - do not decide this yourself.')
        }
      },
      handler: async (args) => {
        const listId = await resolveIdOptional({
          id: args.subscriberListId,
          name: args.subscriberListName,
          resourcePath: '/subscriber-lists',
          filterField: 'name',
          label: 'subscriber list'
        })

        if (listId && args.triggerAutomations === undefined) {
          return textResult('Nothing imported yet. Ask the user whether this list\'s automations should start for the imported contacts, then call again with triggerAutomations true or false.')
        }

        const rows = args.contacts.map(contact => {
          const body = { email: contact.email, ...(contact.customFields || {}) }
          if (contact.name) {
            body.name = contact.name
          }
          if (contact.tags) {
            body.tags = contact.tags
          }
          return body
        })

        let succeeded = 0
        let alreadyOnList = 0
        let statusChanged = 0
        const failures = []

        if (listId) {
          for (let index = 0; index < rows.length; index += IMPORT_BATCH_SIZE) {
            const contacts = rows.slice(index, index + IMPORT_BATCH_SIZE).map((row, offset) => {
              const status = args.contacts[index + offset].status || args.status
              return status ? { ...row, status } : row
            })
            const result = await client.post(`/subscriber-lists/${listId}/import`, { contacts, triggerAutomations: args.triggerAutomations })
            succeeded += result.imported
            alreadyOnList += result.alreadyOnList
            statusChanged += result.statusChanged
            failures.push(...result.errors.map(error => ({ email: error.email, reason: error.message })))
          }
        } else {
          for (const body of rows) {
            try {
              await client.post('/contacts', body)
              succeeded++
            } catch (err) {
              failures.push({ email: body.email, reason: err.message })
            }
          }
        }

        const summary = [`Imported ${succeeded}/${args.contacts.length} contact(s)${listId ? ' to the list' : ''}.`]
        if (alreadyOnList) {
          summary.push(`${alreadyOnList} were already on the list${statusChanged ? ` (${statusChanged} got the new status)` : ' and kept their current status'}.`)
        }
        if (failures.length) {
          const shown = failures.slice(0, MAX_FAILURES_SHOWN).map(f => `${f.email}: ${f.reason}`).join('; ')
          summary.push(`Failed (${failures.length}): ${shown}${failures.length > MAX_FAILURES_SHOWN ? '; ...' : ''}`)
        }
        return textResult(summary.join(' '))
      }
    }
  ]
}
