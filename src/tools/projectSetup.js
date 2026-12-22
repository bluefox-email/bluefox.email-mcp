import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { z } from 'zod'
import { textResult } from '../helpers/errors.js'

// Not using BYO-AWS is normal, not a gap to fill by default - but which alternative to point at depends on
// whether the project is restricted. A restriction is on bluefox.email's shared sending infrastructure
// specifically, so production access (still shared infrastructure) can't lift it - BYO-AWS is the only way
// for a restricted project to resume sending. An unrestricted project genuinely has both options open.
function formatNotByoAwsHint (project) {
  if (project.status === 'byoAwsSes') {
    return ''
  }
  if (project.restricted) {
    return ` This project is restricted (${project.restrictedReason || 'reason not given'}) and cannot send through bluefox.email's shared infrastructure right now - production access would not lift this, since the restriction is on the shared infrastructure itself. The only way to resume sending is to switch to BYO-AWS with set_byo_aws_config.`
  }
  return ` This project is not using BYO-AWS (status: ${project.status}) - it sends through bluefox.email's shared infrastructure, not its own AWS account. Any AWS settings shown here are not used until the project switches to BYO-AWS, and setting them up is not needed by default. It has two independent options: use get_production_access_status / apply_for_production_access to check or raise its limits on the shared infrastructure, or use set_byo_aws_config to send through its own AWS account instead.`
}

function formatAwsConfig (project) {
  const awsConfig = project.awsConfig || {}
  const identities = awsConfig.senderIdentities?.length
    ? awsConfig.senderIdentities.map(identity => `${identity.name} <${identity.email}>${identity.region ? ` (${identity.region})` : ''} [id: ${identity._id}]`).join(', ')
    : 'none'
  return `AWS config for "${project.name}" (status: ${project.status}). Access key: ${awsConfig.accessKeyIdHint || 'none'}. Secret key: ${awsConfig.secretAccessKeyHint || 'none'}. STS role: ${awsConfig.roleArnHint || 'none'}. Region: ${awsConfig.region || 'none'}. Limit: ${awsConfig.limit ?? 'none'} sends/sec. Sender identities: ${identities}.${formatNotByoAwsHint(project)}`
}

export function createProjectSetupTools ({ client, hosted }) {
  return [
    {
      name: 'set_byo_aws_config',
      config: {
        title: 'Set up bring-your-own AWS SES credentials',
        description: 'Submits (or updates) this project\'s own AWS SES credentials - either an STS role ARN or a static access key/secret pair, never both. Setting status: "byoAwsSes" switches the project to send through these credentials instead of bluefox.email\'s shared sending infrastructure. Any credentials, region, limit, or sender identities given are first checked against SES (same as check_aws_credentials), and nothing is saved if that check fails. Setup order: (1) in the user\'s own AWS account, verify the sending domain or email address in SES, in the region they will use; (2) create credentials - the STS role from get_cloudformation_link (recommended) or an access key/secret pair; (3) call this tool once with the credentials, region, limit and senderIdentities together; (4) pass activateByoAwsSes (in the same call or later) to start sending through it. Rules for later changes: every save is checked with the stored values filling in anything not given, so at least one sender identity must already be stored or be given in the same call - changing only the region or limit on a project with no sender identities fails with "Missing Sender Identities", so add senderIdentities in that call. When changing the region, every sender identity must also be verified in SES in the new region. senderIdentities replaces the whole stored list, so include every identity to keep, with its _id from get_aws_config - one still used by a campaign, transactional or triggered email cannot be removed. Region and limit can be changed but not cleared, and the limit must not exceed the SES account\'s max send rate. Use get_aws_config to see what is stored before changing it. This is only for projects that want to run their own AWS account - most projects should use apply_for_production_access instead to raise limits on bluefox.email\'s shared infrastructure without managing AWS themselves.',
        inputSchema: {
          roleArn: z.string().optional().describe('STS role ARN, from the CloudFormation setup - mutually exclusive with accessKeyId/secretAccessKey.'),
          accessKeyId: z.string().optional(),
          secretAccessKey: z.string().optional(),
          region: z.string().optional(),
          limit: z.number().optional().describe('Max sends per second.'),
          senderIdentities: z.array(z.object({ _id: z.string().optional().describe('An existing identity\'s id from get_aws_config, to keep it. Leave out for a new identity.'), name: z.string(), email: z.string(), region: z.string().optional() })).optional(),
          removeAwsConfig: z.enum(['sts', 'accessKey']).optional().describe('Removes just the STS role or just the static keys, leaving the other half (if set) intact.'),
          activateByoAwsSes: z.boolean().optional().describe('Also switches the project\'s status to byoAwsSes.')
        }
      },
      handler: async (args) => {
        const awsConfig = {}
        for (const field of ['roleArn', 'accessKeyId', 'secretAccessKey', 'region', 'limit', 'senderIdentities', 'removeAwsConfig']) {
          if (args[field] !== undefined) {
            awsConfig[field] = args[field]
          }
        }
        const { removeAwsConfig, ...check } = awsConfig
        if (Object.keys(check).length) {
          await client.post('/aws-check', check)
        }
        const body = { awsConfig }
        if (args.activateByoAwsSes) {
          body.status = 'byoAwsSes'
        }
        const result = await client.patch('', body)
        return textResult(`Updated ${formatAwsConfig(result)}`)
      }
    },
    {
      name: 'get_aws_config',
      config: {
        title: 'Get the current BYO-AWS SES configuration',
        description: 'Reads back this project\'s currently configured BYO-AWS region, sending limit, sender identities, and credential hints (the real secrets are never returned). Empty/unset is normal for a project that sends through bluefox.email\'s shared infrastructure instead - use get_production_access_status to check that project\'s status and limits.',
        inputSchema: {}
      },
      handler: async () => {
        const project = await client.get('')
        return textResult(formatAwsConfig(project))
      }
    },
    {
      name: 'check_aws_credentials',
      config: {
        title: 'Validate AWS SES credentials',
        description: 'Checks BYO-AWS credentials against SES directly - verifies the credentials work, every sender identity is actually verified in SES, and the requested limit is within the account\'s max send rate. Omit any field to check against what\'s already stored on the project.',
        inputSchema: {
          roleArn: z.string().optional(),
          accessKeyId: z.string().optional(),
          secretAccessKey: z.string().optional(),
          region: z.string().optional(),
          limit: z.number().optional(),
          senderIdentities: z.array(z.object({ _id: z.string().optional(), name: z.string(), email: z.string() })).optional()
        }
      },
      handler: async (args) => {
        const hasOverride = Object.keys(args).length > 0
        if (!hasOverride) {
          const project = await client.get('')
          if (!project.awsConfig?.roleArn && !project.awsConfig?.accessKeyId) {
            return textResult(`There's no AWS config stored to check.${formatNotByoAwsHint(project)}`)
          }
        }
        await client.post('/aws-check', args)
        return textResult('AWS credentials check passed.')
      }
    },
    {
      name: 'get_cloudformation_link',
      config: {
        title: 'Get the BYO-AWS CloudFormation setup link',
        description: 'Returns the CloudFormation quick-create link for setting up the STS role bluefox.email needs to send through this project\'s own AWS account.',
        inputSchema: {}
      },
      handler: async () => {
        const result = await client.get('/cloudformation-link')
        return textResult(result.link)
      }
    },
    {
      name: 'get_sandbox_deliverability',
      config: {
        title: 'Get sandbox sending deliverability',
        description: 'Reports today\'s sandbox send count plus overall bounce/complaint rates (and their percentage of the platform max) for this project\'s sandbox sending.',
        inputSchema: {}
      },
      handler: async () => {
        const result = await client.get('/sandbox/deliverability')
        return textResult(`Sent today: ${result.sentCount}. Bounce rate: ${result.bounce.rate}% (${result.bounce.pct}% of max). Complaint rate: ${result.complaint.rate}% (${result.complaint.pct}% of max).`)
      }
    },
    {
      name: 'get_production_deliverability',
      config: {
        title: 'Get production sending deliverability',
        description: 'Reports the worst bounce/complaint rate over the last 7/30/90 days, a per-verified-domain breakdown, and this month\'s send count against the monthly limit.',
        inputSchema: {}
      },
      handler: async () => {
        const result = await client.get('/production/deliverability')
        const domains = result.domains.map(d => `${d.domain}: ${d.sent} sent, ${d.bounces} bounces, ${d.complaints} complaints`).join('; ') || 'none'
        return textResult(`Worst bounce rate: ${result.bounce.rate}% (${result.bounce.windowLabel}). Worst complaint rate: ${result.complaint.rate}% (${result.complaint.windowLabel}). This month: ${result.monthly.sent}/${result.monthly.limit || 'unlimited'} sent. Domains: ${domains}.`)
      }
    },
    {
      name: 'test_webhook',
      config: {
        title: 'Send a synthetic test webhook event',
        description: 'Fires a synthetic event of the given type at this project\'s configured webhook URL, to confirm it\'s reachable and correctly signed.',
        inputSchema: {
          type: z.enum(['bounce', 'complaint', 'validation', 'open', 'click', 'pause-subscription', 'unsubscribe', 'subscribe', 'resubscribe', 'sent', 'failed'])
        }
      },
      handler: async (args) => {
        await client.get('/test-webhook', { type: args.type })
        return textResult(`Test "${args.type}" event delivered successfully.`)
      }
    },
    {
      name: 'export_domain_dns',
      config: {
        title: 'Export a domain\'s DNS records as CSV',
        description: `Exports a domain's required DNS records (DKIM, SPF, DMARC, MX) as CSV${hosted ? ' and returns it in the reply' : ' to a local file and reports the saved path'} - handy for handing to whoever manages DNS.`,
        inputSchema: {
          domainId: z.string().describe('Use manage_sending_setup (resource: domain, action: list) to find this.')
        }
      },
      handler: async (args) => {
        const csv = await client.getText(`/domains/${args.domainId}/export/csv`)
        if (hosted) {
          return textResult(`DNS records:\n${csv}`)
        }
        const filePath = path.join(os.tmpdir(), `bluefox-domain-dns-${args.domainId}.csv`)
        await fs.writeFile(filePath, csv, 'utf8')
        return textResult(`Saved DNS records to ${filePath}.`)
      }
    }
  ]
}
