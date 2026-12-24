import { z } from 'zod'
import { textResult, ResolveError } from '../helpers/errors.js'
import { splitTool } from './splitTool.js'

function formatDnsRecord (record) {
  return `${record.type} ${record.name} -> ${record.value}${record.priority ? ` (priority ${record.priority})` : ''}`
}

function formatRequiredDns (requiredDns) {
  if (!requiredDns) {
    return ''
  }
  const records = [...(requiredDns.dkimCNAMEs || []), requiredDns.mx, requiredDns.spf, requiredDns.dmarc].filter(Boolean)
  return records.map(formatDnsRecord).join('\n')
}

function formatDomainDetail (domain) {
  const observed = domain.observed || {}
  return (
    `"${domain.domain}" (id ${domain._id}, region ${domain.region}) - ` +
    `DKIM: ${observed.dkim?.allOk ? 'verified' : 'not verified'}, SPF: ${observed.spf?.present ? 'present' : 'missing'}, ` +
    `DMARC: ${observed.dmarc?.present ? 'present' : 'missing'}, MX: ${observed.mx?.present ? 'present' : 'missing'}. ` +
    `Overall: ${observed.allOk ? 'fully verified' : 'not fully verified'}.`
  )
}

function formatSenderIdentityDetail (identity, isDefault) {
  return `"${identity.email}"${identity.name ? ` (${identity.name})` : ''} (id ${identity._id}, region ${identity.region})${isDefault ? ' [default]' : ''}.`
}

async function resolveDomainId (client, { domainId, domain, region }) {
  if (domainId) {
    return domainId
  }
  if (!domain) {
    throw new ResolveError('Either domainId or domain is required.')
  }
  const list = await client.get('/domains', { filter: { domain, region } })
  if (list.items.length === 0) {
    throw new ResolveError(`No domain "${domain}"${region ? ` in region ${region}` : ''} found. Double-check the domain, or pass domainId if you already have it.`)
  }
  if (list.items.length > 1) {
    throw new ResolveError(`Multiple domains named "${domain}" exist across regions - specify region or pass domainId instead.`)
  }
  return list.items[0]._id
}

async function resolveSenderIdentityId (client, { senderIdentityId, senderIdentityEmail }) {
  if (senderIdentityId) {
    return senderIdentityId
  }
  if (!senderIdentityEmail) {
    throw new ResolveError('Either senderIdentityId or senderIdentityEmail is required.')
  }
  const list = await client.get('/sender-identities', { filter: { email: senderIdentityEmail } })
  if (list.items.length === 0) {
    throw new ResolveError(`No sender identity with email "${senderIdentityEmail}" found. Double-check the email, or pass senderIdentityId if you already have it.`)
  }
  if (list.items.length > 1) {
    throw new ResolveError(`Multiple sender identities have email "${senderIdentityEmail}" - pass senderIdentityId instead.`)
  }
  return list.items[0]._id
}

export function createSendingSetupTools ({ client }) {
  const domain = { domainId: true, domain: true, region: true }
  const senderIdentity = { senderIdentityId: true, senderIdentityEmail: true }
  return [
    ...splitTool({
      inputSchema: {
        domainId: z.string().optional().describe('Alternative to domain (the domain list never shows ids, so either works).'),
        senderIdentityId: z.string().optional().describe('Alternative to senderIdentityEmail (the sender identity list never shows ids, so either works).'),
        domain: z.string().optional().describe('Alternative to domainId - matched by exact domain string (plus region, if the same domain exists in more than one).'),
        region: z.string().optional().describe('Used to tell apart the same domain in more than one region.'),
        email: z.string().optional().describe('The from-address to send as. Its domain must already be a verified domain in the given region.'),
        senderIdentityEmail: z.string().optional().describe('Alternative to senderIdentityId - matched by exact email.'),
        name: z.string().optional().describe('A display name for the sender.')
      },
      handler: async (args) => {
        if (args.resource === 'region') {
          const result = await client.get('/regions')
          if (!result.regions?.length) {
            return textResult('No sending regions are configured for this project yet.')
          }
          return textResult(`Available sending regions: ${result.regions.join(', ')}.`)
        }

        const resourcePath = args.resource === 'domain' ? '/domains' : '/sender-identities'

        if (args.action === 'list') {
          const list = await client.get(resourcePath)
          if (list.count === 0) {
            return textResult(args.resource === 'domain' ? 'No domains have been added yet.' : 'No sender identities have been added yet.')
          }
          if (args.resource === 'domain') {
            const summary = list.items.map(formatDomainDetail).join('\n')
            return textResult(`${list.count} domain(s):\n${summary}`)
          }
          const summary = list.items.map((s, i) => `${s.email}${s.name ? ` (${s.name})` : ''}${i === 0 ? ' [default]' : ''}`).join(', ')
          return textResult(`${list.count} sender identit(y/ies): ${summary}. The default is whichever one is sent from when an email doesn't specify a sender identity - it's always the first one in this list.`)
        }

        if (args.action === 'create') {
          if (args.resource === 'domain') {
            const result = await client.post('/domains', { domain: args.domain, region: args.region })
            const dns = formatRequiredDns(result.requiredDns)
            return textResult(`Added domain "${result.domain}" (id ${result._id}). Add these DNS records, then use check_sending_domain_dns to verify:\n${dns}`)
          }
          const result = await client.post('/sender-identities', { email: args.email, name: args.name, region: args.region })
          return textResult(`Added sender identity: ${formatSenderIdentityDetail(result)}`)
        }

        if (args.action === 'get') {
          if (args.resource === 'domain') {
            const domainId = await resolveDomainId(client, { domainId: args.domainId, domain: args.domain, region: args.region })
            const result = await client.get(`/domains/${domainId}`)
            return textResult(formatDomainDetail(result))
          }
          const senderIdentityId = await resolveSenderIdentityId(client, { senderIdentityId: args.senderIdentityId, senderIdentityEmail: args.senderIdentityEmail })
          const list = await client.get('/sender-identities')
          const index = list.items.findIndex(item => item._id === senderIdentityId)
          if (index === -1) {
            throw new ResolveError(`No sender identity with id "${senderIdentityId}" found.`)
          }
          return textResult(formatSenderIdentityDetail(list.items[index], index === 0))
        }

        if (args.action === 'check_dns') {
          const domainId = await resolveDomainId(client, { domainId: args.domainId, domain: args.domain, region: args.region })
          const result = await client.post(`/domains/${domainId}/check`)
          if (result.observed?.dkim?.allOk) {
            return textResult(`Domain "${result.domain}" DKIM is now verified.`)
          }
          const dns = formatRequiredDns(result.requiredDns)
          return textResult(`Domain "${result.domain}" DKIM is still not verified. Make sure these DNS records are set:\n${dns}`)
        }

        if (args.action === 'set_default') {
          const senderIdentityId = await resolveSenderIdentityId(client, { senderIdentityId: args.senderIdentityId, senderIdentityEmail: args.senderIdentityEmail })
          const result = await client.post(`/sender-identities/${senderIdentityId}/set-default`)
          return textResult(`"${result.email}" is now the default sender identity.`)
        }

        const id = args.resource === 'domain'
          ? await resolveDomainId(client, { domainId: args.domainId, domain: args.domain, region: args.region })
          : await resolveSenderIdentityId(client, { senderIdentityId: args.senderIdentityId, senderIdentityEmail: args.senderIdentityEmail })
        await client.del(`${resourcePath}/${id}`)
        return textResult(args.resource === 'domain' ? 'Deleted the domain.' : 'Deleted the sender identity.')
      }
    }, [
      {
        name: 'list_sending_domains',
        title: 'List sending domains',
        description: 'Lists the domains this project sends from, with their DNS verification status.',
        fixed: { resource: 'domain', action: 'list' }
      },
      {
        name: 'get_sending_domain',
        title: 'Get a sending domain',
        description: 'Shows the full per-record DNS status for one sending domain - use when list_sending_domains\' summary isn\'t enough.',
        fixed: { resource: 'domain', action: 'get' },
        params: domain
      },
      {
        name: 'add_sending_domain',
        title: 'Add a sending domain',
        description: 'Adds a domain to send from and returns the DNS records to set for it. Not available on BYO AWS SES projects.',
        fixed: { resource: 'domain', action: 'create' },
        required: ['domain', 'region'],
        params: { domain: 'The domain to add, e.g. "example.com".', region: 'Required - an AWS region this project is set up to send from. Use list_sending_regions to see valid values first.' }
      },
      {
        name: 'check_sending_domain_dns',
        title: 'Check a sending domain\'s DNS',
        description: 'Re-checks a sending domain\'s DNS records. Once DKIM passes, a default sender identity can be created for it automatically. Not available on BYO AWS SES projects.',
        fixed: { resource: 'domain', action: 'check_dns' },
        params: domain
      },
      {
        name: 'delete_sending_domain',
        title: 'Delete a sending domain',
        description: 'Removes a sending domain. Not available on BYO AWS SES projects.',
        fixed: { resource: 'domain', action: 'delete' },
        params: domain
      },
      {
        name: 'list_sender_identities',
        title: 'List sender identities',
        description: 'Lists the from-addresses (sender identities) this project sends as. The first one is the default.',
        fixed: { resource: 'sender_identity', action: 'list' }
      },
      {
        name: 'get_sender_identity',
        title: 'Get a sender identity',
        description: 'Shows full detail for one sender identity.',
        fixed: { resource: 'sender_identity', action: 'get' },
        params: senderIdentity
      },
      {
        name: 'create_sender_identity',
        title: 'Create a sender identity',
        description: 'Adds a from-address to send as. Its email address domain must already be added and DKIM-verified in the given region.',
        fixed: { resource: 'sender_identity', action: 'create' },
        required: ['email', 'name', 'region'],
        params: { email: true, name: true, region: 'Required - an AWS region this project is set up to send from. Use list_sending_regions to see valid values first.' }
      },
      {
        name: 'set_default_sender_identity',
        title: 'Set the default sender identity',
        description: 'Makes a sender identity the default - the one emails are sent from when they don\'t name one. There is no separate "default" flag: this moves it to the front of the list.',
        fixed: { resource: 'sender_identity', action: 'set_default' },
        params: senderIdentity
      },
      {
        name: 'delete_sender_identity',
        title: 'Delete a sender identity',
        description: 'Removes a sender identity.',
        fixed: { resource: 'sender_identity', action: 'delete' },
        params: senderIdentity
      },
      {
        name: 'list_sending_regions',
        title: 'List sending regions',
        description: 'Lists the AWS regions this project can send from.',
        fixed: { resource: 'region', action: 'list' }
      }
    ])
  ]
}
