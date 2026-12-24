import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { extractCustomFields } from '../helpers/contactFields.js'
import { splitTool } from './splitTool.js'

const MAX_FAILURES_SHOWN = 10
const IMPORT_BATCH_SIZE = 1000

function csvEscape (value) {
  const str = value === undefined || value === null ? '' : String(value)
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
}

function toCsv (rows, fields) {
  const lines = [fields.join(',')]
  for (const row of rows) {
    lines.push(fields.map(field => csvEscape(row[field])).join(','))
  }
  return lines.join('\n')
}

export function createContactOpsTools ({ client, resolveIdOrRequired, hosted }) {
  async function runPerContact (emails, action) {
    let succeeded = 0
    const failures = []
    for (const email of emails) {
      try {
        await action(email)
        succeeded++
      } catch (err) {
        failures.push({ email, reason: err.message })
      }
    }
    return { succeeded, failures }
  }

  function formatBatchResult (verb, total, succeeded, failures, note) {
    const summary = [`${verb} ${succeeded}/${total} contact(s).`]
    if (note) {
      summary.push(note)
    }
    if (failures.length) {
      const shown = failures.slice(0, MAX_FAILURES_SHOWN).map(f => `${f.email}: ${f.reason}`).join('; ')
      summary.push(`Failed (${failures.length}): ${shown}${failures.length > MAX_FAILURES_SHOWN ? '; ...' : ''}`)
    }
    return textResult(summary.join(' '))
  }

  return [
    ...splitTool({
      inputSchema: {
        emails: z.array(z.string()).describe('The contacts to act on.'),
        tags: z.array(z.string()).optional(),
        subscriberListId: z.string().optional(),
        subscriberListName: z.string().optional().describe('The list, by name - looked up automatically. Provide this if you do not already have the id.'),
        triggerAutomations: z.boolean().optional().describe('Required: whether the list\'s automations start for the contacts newly added to it. Ask the user - do not decide this yourself.')
      },
      handler: async (args) => {
        let listId
        if (args.action === 'subscribe_to_list' || args.action === 'unsubscribe_from_list') {
          listId = await resolveIdOrRequired({
            id: args.subscriberListId,
            name: args.subscriberListName,
            resourcePath: '/subscriber-lists',
            filterField: 'name',
            label: 'subscriber list'
          })
        }

        if (args.action === 'subscribe_to_list') {
          if (args.triggerAutomations === undefined) {
            return textResult('Nothing changed yet. Ask the user whether this list\'s automations should start for these contacts, then call again with triggerAutomations true or false.')
          }
          let imported = 0
          let alreadyOnList = 0
          const failures = []
          const existingEmails = []
          for (const email of args.emails) {
            try {
              await client.get(`/contacts/${encodeURIComponent(email)}`)
              existingEmails.push(email)
            } catch (err) {
              failures.push({ email, reason: err.status === 404 ? 'no contact with this email - create it first' : err.message })
            }
          }
          for (let index = 0; index < existingEmails.length; index += IMPORT_BATCH_SIZE) {
            const contacts = existingEmails.slice(index, index + IMPORT_BATCH_SIZE).map(email => ({ email }))
            const result = await client.post(`/subscriber-lists/${listId}/import`, { contacts, triggerAutomations: args.triggerAutomations })
            imported += result.imported
            alreadyOnList += result.alreadyOnList
            failures.push(...result.errors.map(error => ({ email: error.email, reason: error.message })))
          }
          const note = alreadyOnList ? `${alreadyOnList} were already on the list and kept their current status.` : undefined
          return formatBatchResult('Subscribed', args.emails.length, imported, failures, note)
        }

        let action
        let verb
        if (args.action === 'delete') {
          verb = 'Deleted'
          action = email => client.del(`/contacts/${encodeURIComponent(email)}`)
        } else if (args.action === 'add_tags' || args.action === 'remove_tags') {
          verb = args.action === 'add_tags' ? 'Tagged' : 'Untagged'
          action = async email => {
            const contact = await client.get(`/contacts/${encodeURIComponent(email)}`)
            const current = new Set(contact.tags || [])
            for (const tag of (args.tags || [])) {
              if (args.action === 'add_tags') {
                current.add(tag)
              } else {
                current.delete(tag)
              }
            }
            return client.patch(`/contacts/${encodeURIComponent(email)}`, { tags: [...current] })
          }
        } else if (args.action === 'add_to_suppression_list') {
          verb = 'Suppressed'
          action = email => client.post('/suppression-list', { email })
        } else {
          verb = 'Unsubscribed'
          action = email => client.patch(`/subscriber-lists/${listId}/subscribers/${encodeURIComponent(email)}`, { status: 'unsubscribed' })
        }

        const { succeeded, failures } = await runPerContact(args.emails, action)
        return formatBatchResult(verb, args.emails.length, succeeded, failures)
      }
    }, [
      {
        name: 'bulk_delete_contacts',
        title: 'Delete many contacts',
        description: 'Deletes many contacts at once (by email) and removes them from every list. A failure on one does not stop the rest.',
        fixed: { action: 'delete' },
        params: { emails: true }
      },
      {
        name: 'bulk_add_contact_tags',
        title: 'Tag many contacts',
        description: 'Adds tags to many contacts at once (by email), keeping their other tags. A failure on one does not stop the rest.',
        fixed: { action: 'add_tags' },
        params: { emails: true, tags: z.array(z.string()).describe('The tags to add.') }
      },
      {
        name: 'bulk_remove_contact_tags',
        title: 'Untag many contacts',
        description: 'Removes tags from many contacts at once (by email), keeping their other tags. A failure on one does not stop the rest.',
        fixed: { action: 'remove_tags' },
        params: { emails: true, tags: z.array(z.string()).describe('The tags to remove.') }
      },
      {
        name: 'bulk_suppress_contacts',
        title: 'Suppress many contacts',
        description: 'Adds many emails to this project\'s suppression list at once, which blocks all future sends to them from this project. A failure on one does not stop the rest.',
        fixed: { action: 'add_to_suppression_list' },
        params: { emails: true }
      },
      {
        name: 'bulk_subscribe_contacts_to_list',
        title: 'Subscribe many contacts to a list',
        description: 'Works like the app\'s bulk "assign to list": it only acts on existing contacts (an email with no contact is reported as failed, not created), and contacts not yet on the list are added as active, skipping double opt-in (no verification email), so only use it for people who already agreed to receive emails. Contacts already on the list keep their current status, so it cannot resubscribe anyone who unsubscribed - use add_list_subscriber for that. Always ask the user whether the list\'s automations should start for these contacts and pass triggerAutomations - never choose it yourself.',
        fixed: { action: 'subscribe_to_list' },
        params: { emails: true, ...{ subscriberListId: true, subscriberListName: true }, triggerAutomations: true }
      },
      {
        name: 'bulk_unsubscribe_contacts_from_list',
        title: 'Unsubscribe many contacts from a list',
        description: 'Unsubscribes many contacts from one subscriber list at once (by email). Their other lists are not affected. A failure on one does not stop the rest.',
        fixed: { action: 'unsubscribe_from_list' },
        params: { emails: true, ...{ subscriberListId: true, subscriberListName: true } }
      }
    ]),
    ...splitTool({
      inputSchema: {
        reason: z.enum(['bounce', 'complaint', 'validation']),
        confirm: z.boolean().optional().describe('Set to true only after showing the user the emails this deletes and getting their explicit go-ahead. Omit or leave false to preview which contacts would be deleted.')
      },
      handler: async (args) => {
        const emails = []
        for (const reason of [args.reason, `${args.reason} (imported)`]) {
          const found = []
          let page
          do {
            page = await client.get('/suppression-list', { filter: { reason }, limit: 30, skip: found.length })
            found.push(...page.items.map(item => item.email))
          } while (page.items.length && found.length < page.count)
          emails.push(...found)
        }
        if (!emails.length) {
          return textResult(`No contacts are suppressed for "${args.reason}".`)
        }

        if (!args.deleteContacts || !args.confirm) {
          const shown = emails.slice(0, MAX_FAILURES_SHOWN).join(', ')
          const next = args.deleteContacts ? 'Nothing deleted yet - call delete_suppressed_contacts again with confirm: true once the user has reviewed this and agreed.' : 'Use delete_suppressed_contacts to delete them.'
          return textResult(`${emails.length} contact(s) suppressed for "${args.reason}": ${shown}${emails.length > MAX_FAILURES_SHOWN ? ', ...' : ''}. ${next}`)
        }

        let noContact = 0
        const { succeeded, failures } = await runPerContact(emails, email => client.del(`/contacts/${encodeURIComponent(email)}`).catch(err => {
          // a suppressed email with no matching contact (already deleted, or suppressed before ever being a contact) isn't a real failure
          if (err.name === 'NOT_FOUND') {
            noContact++
            return undefined
          }
          throw err
        }))
        return formatBatchResult('Deleted', emails.length, succeeded - noContact, failures, noContact ? `${noContact} suppressed email(s) had no contact to delete.` : undefined)
      }
    }, [
      {
        name: 'find_suppressed_contacts',
        title: 'Find bounced or complained contacts',
        description: 'Lists the emails on the project suppression list for one reason: bounce, complaint, or validation (addresses SES Auto Validation flagged as likely undeliverable). Entries added by a contact import ("bounce (imported)", "complaint (imported)") are included. Use delete_suppressed_contacts to delete those contacts.',
        fixed: { deleteContacts: false },
        params: { reason: true }
      },
      {
        name: 'delete_suppressed_contacts',
        title: 'Delete bounced or complained contacts',
        description: 'Deletes every contact whose email is on the project suppression list for one reason: bounce, complaint, or validation (addresses SES Auto Validation flagged as likely undeliverable). Entries added by a contact import ("bounce (imported)", "complaint (imported)") are included. Cannot be undone. Requires confirm: true; without it, it only lists who would be deleted.',
        fixed: { deleteContacts: true },
        params: { reason: true, confirm: true }
      }
    ]),
    {
      name: 'export_contacts',
      config: {
        title: 'Export contacts as CSV',
        description: `Downloads every contact on the project as CSV (email, name, tags, custom fields, subscriber lists, engagement dates, created/updated timestamps)${hosted ? ' and returns it in the reply' : ' to a local file and reports the saved path'}.`,
        inputSchema: {}
      },
      handler: async () => {
        const rows = []
        let skip = 0
        const limit = 100
        let total = Infinity
        while (rows.length < total) {
          const page = await client.get('/contacts', { limit, skip })
          total = page.count
          rows.push(...page.items)
          if (!page.items.length) {
            break
          }
          skip += limit
        }

        if (!rows.length) {
          return textResult('This project has no contacts to export.')
        }

        const customFieldNames = [...new Set(rows.flatMap(row => Object.keys(extractCustomFields(row))))]
        const fields = ['email', 'name', 'tags', '_lists', ...customFieldNames, 'lastOpenDate', 'lastClickDate', 'lastReceiveDate', 'createdAt', 'updatedAt']
        const flatRows = rows.map(row => ({
          email: row.email,
          name: row.name,
          tags: (row.tags || []).join(';'),
          _lists: (row._lists || []).join(';'),
          ...extractCustomFields(row),
          lastOpenDate: row.lastOpenDate,
          lastClickDate: row.lastClickDate,
          lastReceiveDate: row.lastReceiveDate,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt
        }))

        if (hosted) {
          return textResult(`Exported ${rows.length} contact(s):\n${toCsv(flatRows, fields)}`)
        }

        const filePath = path.join(os.tmpdir(), `bluefox-contacts-export-${Date.now()}.csv`)
        await fs.writeFile(filePath, toCsv(flatRows, fields), 'utf8')

        return textResult(`Exported ${rows.length} contact(s) to ${filePath}.`)
      }
    },
    {
      name: 'resend_verification_email',
      config: {
        title: 'Resend a double opt-in verification email',
        description: 'Resends the confirmation email to a contact who is still "unverified" on a list with double opt-in enabled. Every call sends another email, so only use it when the user asks. For an unsubscribed contact waiting to confirm, use update_list_subscriber with status "active" instead.',
        inputSchema: {
          email: z.string(),
          subscriberListId: z.string().optional(),
          subscriberListName: z.string().optional().describe('Looked up automatically.')
        }
      },
      handler: async (args) => {
        const listId = await resolveIdOrRequired({
          id: args.subscriberListId,
          name: args.subscriberListName,
          resourcePath: '/subscriber-lists',
          filterField: 'name',
          label: 'subscriber list'
        })
        await client.post(`/subscriber-lists/${listId}/contacts/${encodeURIComponent(args.email)}/resend-verification-email`)
        return textResult(`Resent the verification email to ${args.email}.`)
      }
    }
  ]
}
