import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { splitTool } from './splitTool.js'

function formatWebhook (webhook) {
  const events = ['bounce', 'complaint', 'validation', 'click', 'open', 'sent', 'failed', 'subscription'].filter(event => webhook[event])
  return `Webhook: ${webhook.url} - events: ${events.join(', ') || 'none'}.`
}

export function createWebhookTools ({ client }) {
  return [
    ...splitTool({
      inputSchema: {
        url: z.string().optional().describe('The endpoint bluefox.email will POST events to.'),
        secretKey: z.string().optional().describe('Must match one of the project\'s API keys.'),
        bounce: z.boolean().optional(),
        complaint: z.boolean().optional(),
        validation: z.boolean().optional().describe('SES Auto Validation skipped the send (low-confidence address). Not counted as a bounce.'),
        click: z.boolean().optional(),
        open: z.boolean().optional(),
        sent: z.boolean().optional(),
        failed: z.boolean().optional(),
        subscription: z.boolean().optional()
      },
      handler: async (args) => {
        if (args.action === 'get') {
          const webhook = await client.get('/webhook')
          if (!webhook) {
            return textResult('This project has no webhook configured.')
          }
          return textResult(formatWebhook(webhook))
        }

        if (args.action === 'set') {
          const result = await client.patch('/webhook', {
            url: args.url,
            secretKey: args.secretKey,
            bounce: args.bounce,
            complaint: args.complaint,
            validation: args.validation,
            click: args.click,
            open: args.open,
            sent: args.sent,
            failed: args.failed,
            subscription: args.subscription
          })
          return textResult(`Set ${formatWebhook(result)}`)
        }

        await client.del('/webhook')
        return textResult('Removed the webhook.')
      }
    }, [
      {
        name: 'get_webhook',
        title: 'Get the project webhook',
        description: 'Shows the project\'s webhook (at most one): its URL and which events it receives.',
        fixed: { action: 'get' }
      },
      {
        name: 'set_webhook',
        title: 'Set the project webhook',
        description: 'Creates or replaces the project\'s webhook (a project has at most one). This always replaces the whole configuration (there is no partial update) - include every event flag you want enabled, not just the ones changing. secretKey must exactly match one of this project\'s existing API keys (ask the user for it from Project Settings > API Keys, since it cannot be listed here).',
        fixed: { action: 'set' },
        required: ['url', 'secretKey'],
        params: { url: true, secretKey: true, bounce: true, complaint: true, validation: true, click: true, open: true, sent: true, failed: true, subscription: true }
      },
      {
        name: 'delete_webhook',
        title: 'Remove the project webhook',
        description: 'Removes the project\'s webhook, so no more events are sent to it.',
        fixed: { action: 'delete' }
      }
    ])
  ]
}
