import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { formatAutomationDetail, formatAutomationSummaryLine, formatTrigger, formatExitCriteria, listSteps, formatEmailStats } from './automationFormat.js'
import { timelineInputSchema, buildStatsQuery, formatTimeline } from './statsTimeline.js'
import { CONTACT_MERGE_TAGS } from './mergeTags.js'
import { chamaileonInputSchema, chamaileonOutputSchema, missingUnsubscribeWarning, readChamaileonDocument, writeChamaileonDocument } from '../helpers/chamaileonDocument.js'

const NODE_TYPES = ['delay', 'send-email', 'filter-audience', 'branch', 'complete', 'set-value', 'notify', 'manage-tags', 'webhook', 'condition']

const TRIGGER_TYPES = ['contact-added', 'contact-updated', 'enter-segment', 'leave-segment', 'time-based']

const CONDITION_OPERATORS = ['any', 'equals', 'does-not-equal', 'contains', 'does-not-contain', 'is-empty', 'is-not-empty', 'is-opened', 'is-clicked', 'is-not-opened', 'is-not-clicked', 'is-true', 'is-false', 'greater-than', 'greater-than-or-equal', 'less-than', 'less-than-or-equal', 'has-tag', 'does-not-have-tag']

function conditionProperty (args) {
  return ['has-tag', 'does-not-have-tag'].includes(args.operator) ? 'tags' : args.property
}

const FEED_SCHEMA = z.array(z.object({
  url: z.string(),
  feedType: z.enum(['rss-xml', 'json']).describe('"rss-xml" covers both RSS and Atom XML feeds.'),
  variableName: z.string().describe('No spaces. The Handlebars variable this feed is looped over as in the body, e.g. {{#each <variableName>.item}}...{{/each}} for RSS, {{#each <variableName>.entry}}...{{/each}} for Atom, or a JSON-source-dependent key for "json" - inspect the feed to find it.'),
  maxItems: z.number().optional().describe('Informational only - NOT enforced when sent. To actually limit items, pass limit/skip as hash args on the each tag itself, e.g. {{#each news.item limit=5 skip=0}}.'),
  required: z.boolean().optional()
})).optional()

const CONFIRM_DESCRIPTION = 'Set to true only after showing the user the automation\'s full current state (via manage_automation with action "get") and getting their explicit go-ahead - never infer confirmation from conversational tone. Omit or leave false to preview what this action would do without applying it.'

async function resolveAutomationId ({ resolveIdOrRequired, id, name }) {
  return resolveIdOrRequired({ id, name, resourcePath: '/automations', filterField: 'name', label: 'automation' })
}

// Which step sends a given email - checks the live sequence first, then the unmerged draft
function findEmailStepLabel (automation, emailId) {
  const live = listSteps(automation.sequence).find(step => step.node.emailId === emailId)
  if (live) {
    return live.label
  }
  const draft = listSteps(automation.draftSequence).find(step => step.node.emailId === emailId)
  if (draft) {
    return `${draft.label} (draft only, not live yet)`
  }
  return 'not used by any step'
}

// A paused run is waiting at a delay step, not stuck - say when it continues
function formatRunningStatus (item) {
  if (item.status === 'paused' && item.pauseUntil) {
    return `waiting until ${new Date(item.pauseUntil).toISOString()}`
  }
  return item.status
}

// Shared by manage_automation's create action and manage_automation_trigger's set action, so the
// two ways to end up with a trigger body build it identically.
async function buildTriggerFromArgs ({ resolveIdOptional, args }) {
  const subscriberListId = await resolveIdOptional({ id: args.subscriberListId, name: args.subscriberListName, resourcePath: '/subscriber-lists', filterField: 'name', label: 'subscriber list' })
  const segmentId = await resolveIdOptional({ id: args.segmentId, name: args.segmentName, resourcePath: '/segments', filterField: 'name', label: 'segment' })
  const trigger = { type: args.type, subscriberListId, segmentId }
  if (args.property) {
    trigger.property = args.property
  }
  if (args.fromOperator || args.fromValue !== undefined) {
    trigger.from = { operator: args.fromOperator, value: args.fromValue }
  }
  if (args.toOperator || args.toValue !== undefined) {
    trigger.to = { operator: args.toOperator, value: args.toValue }
  }
  if (args.schedule) {
    trigger.schedule = args.schedule
  }
  if (args.time) {
    trigger.time = args.time
  }
  if (args.dayOf !== undefined) {
    trigger.dayOf = args.dayOf
  }
  if (args.nthOf !== undefined) {
    trigger.nthOf = args.nthOf
  }
  if (args.runOnce !== undefined) {
    trigger.runOnce = args.runOnce
  }
  return trigger
}

// Shared by every lifecycle tool below (activate/merge/discard/pause/resume) and by manage_automation's delete
// action: fetches the automation and, unless confirm:true was passed, returns a side-effect-free preview built
// from the exact same formatter a "get" call would show - so a model that calls this without confirm still can't
// cause a mutation, and has everything it needs to summarize the automation to the user before calling again.
async function previewUnlessConfirmed ({ client, resolveIdOrRequired, id, name, confirm, verb }) {
  const automationId = await resolveAutomationId({ resolveIdOrRequired, id, name })
  const automation = await client.get(`/automations/${automationId}`)
  if (!confirm) {
    return {
      automationId,
      result: textResult(`Not yet applied - ${verb} requires confirmation. Here is the automation's current full state:\n\n${formatAutomationDetail(automation)}\n\nCall this tool again with confirm: true once the user has reviewed this and agreed.`)
    }
  }
  return { automationId, result: null }
}

function lifecycleTool ({ client, resolveIdOrRequired }, { name, title, pastTense, verb, description, path }) {
  return {
    name,
    config: {
      title,
      description,
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('The automation, by name - looked up automatically. Provide this if you do not already have the id.'),
        confirm: z.boolean().optional().describe(CONFIRM_DESCRIPTION)
      }
    },
    handler: async (args) => {
      const { automationId, result: preview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: args.automationId, name: args.automationName, confirm: args.confirm, verb })
      if (preview) {
        return preview
      }
      const result = await client.post(`/automations/${automationId}${path}`, { confirm: true })
      if (result.hasErrors) {
        return textResult(`Validation failed - nothing was changed:\n\n${formatAutomationDetail(result)}`)
      }
      const warning = result.runningAutomationUpdateFailures
        ? `\n\nWarning: ${result.runningAutomationUpdateFailures} contact(s) already in this automation failed to update to the new sequence - they may still be on the old one.`
        : ''
      return textResult(`${pastTense}:\n\n${formatAutomationDetail(result)}${warning}`)
    }
  }
}

export function createAutomationTools ({ client, resolveIdOrRequired, resolveIdOptional }) {
  return [
    {
      name: 'manage_automation',
      config: {
        title: 'Manage automations',
        description: 'Automations are bluefox.email\'s visual workflow builder: a trigger plus a sequence of steps (delay, send email, filter/branch on audience, set a value, manage tags, call a webhook). Draft automations can be edited freely and every edit here applies immediately, mirroring the dashboard UI exactly. Once an automation is active, structural edits (trigger, exit criteria, and every node change from manage_automation_node/manage_automation_email_content) are automatically staged as an unmerged draft instead of touching what is actually running - use activate_automation/merge_automation_draft/discard_automation_draft/pause_automation/resume_automation to move between states, each of which requires explicit confirmation. Creating an automation always requires a trigger up front, either duplicated via basedOnId/basedOnName or specified with the trigger fields below (same shape as manage_automation_trigger) - there is no way to create one trigger-less and set the trigger afterward.',
        inputSchema: {
          action: z.enum(['list', 'get', 'create', 'update_name', 'delete']),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('The automation to get/update/delete, by name - looked up automatically. Provide this if you do not already have the id.'),
          name: z.string().optional().describe('create (required), or update_name to rename.'),
          basedOnId: z.string().optional().describe('create only - duplicate an existing automation (its trigger and full sequence) as the starting point instead of specifying trigger fields below. The new automation always starts in "draft" status regardless of the source\'s status.'),
          basedOnName: z.string().optional().describe('create only - same as basedOnId, by the source automation\'s name.'),
          type: z.enum(TRIGGER_TYPES).optional().describe('create only, when not using basedOnId/basedOnName - required. The trigger type.'),
          subscriberListId: z.string().optional().describe('create only. Without basedOnId/basedOnName: required, the trigger\'s subscriber list. With basedOnId/basedOnName: optional, overrides the duplicated trigger\'s subscriber list to clone the automation onto a different list.'),
          subscriberListName: z.string().optional().describe('Same as subscriberListId, by list name.'),
          segmentId: z.string().optional().describe('create only, when not using basedOnId/basedOnName - required for enter-segment/leave-segment.'),
          segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
          property: z.string().optional().describe('create only, when not using basedOnId/basedOnName, contact-updated - the contact field to watch.'),
          fromOperator: z.string().optional().describe('create only, when not using basedOnId/basedOnName, contact-updated - e.g. "equals", "any". See manage_segment for the full operator list.'),
          fromValue: z.string().optional(),
          toOperator: z.string().optional(),
          toValue: z.string().optional(),
          schedule: z.enum(['daily', 'weekday', 'weekly', 'monthly', 'monthly-on-the-nth']).optional().describe('create only, when not using basedOnId/basedOnName, time-based.'),
          time: z.string().optional().describe('create only, when not using basedOnId/basedOnName, time-based - "HH:MM", 24h. Defaults to 09:00.'),
          dayOf: z.union([z.string(), z.array(z.string())]).optional().describe('create only, when not using basedOnId/basedOnName, time-based - required for weekly/monthly/monthly-on-the-nth.'),
          nthOf: z.number().optional().describe('create only, when not using basedOnId/basedOnName, time-based monthly-on-the-nth - which occurrence (e.g. 2 for "the 2nd Tuesday").'),
          runOnce: z.boolean().optional().describe('create only, when not using basedOnId/basedOnName - whether a contact who already ran this automation before can enter it again the next time the trigger matches (false), or only ever enters once, forever (true, the default). Has no effect on time-based triggers, which always run on schedule for every matching contact regardless of this setting.'),
          confirm: z.boolean().optional().describe(`delete only. ${CONFIRM_DESCRIPTION}`)
        }
      },
      handler: async (args) => {
        if (args.action === 'list') {
          const list = await client.get('/automations', { limit: 30 })
          if (list.count === 0) {
            return textResult('No automations are defined yet.')
          }
          const lines = list.items.map(formatAutomationSummaryLine).join('\n')
          return textResult(`${list.count} automation(s):\n${lines}${list.count > list.items.length ? '\n(more not shown)' : ''}`)
        }

        if (args.action === 'create') {
          const basedOn = await resolveIdOptional({ id: args.basedOnId, name: args.basedOnName, resourcePath: '/automations', filterField: 'name', label: 'automation' })
          const body = { name: args.name }
          if (basedOn) {
            body.basedOn = basedOn
            const subscriberListId = await resolveIdOptional({ id: args.subscriberListId, name: args.subscriberListName, resourcePath: '/subscriber-lists', filterField: 'name', label: 'subscriber list' })
            if (subscriberListId) {
              body.subscriberListId = subscriberListId
            }
          } else {
            if (!args.type) {
              return textResult('A trigger is required to create an automation. Either provide basedOnId/basedOnName to duplicate one, or provide "type" (contact-added, contact-updated, enter-segment, leave-segment, time-based) plus the fields it needs - see manage_automation\'s schema for the full list.')
            }
            body.trigger = await buildTriggerFromArgs({ resolveIdOptional, args })
          }
          const result = await client.post('/automations', body)
          return textResult(`Created automation:\n\n${formatAutomationDetail(result)}`)
        }

        if (args.action === 'delete') {
          const { automationId, result: preview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: args.automationId, name: args.automationName, confirm: args.confirm, verb: 'deleting this automation (this also deletes its email content and running-contact history and cannot be undone)' })
          if (preview) {
            return preview
          }
          await client.del(`/automations/${automationId}`, { confirm: 'true' })
          return textResult('Deleted the automation.')
        }

        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'get') {
          const automation = await client.get(`/automations/${automationId}`)
          return textResult(formatAutomationDetail(automation))
        }

        const result = await client.patch(`/automations/${automationId}`, { name: args.name })
        return textResult(`Renamed automation:\n\n${formatAutomationDetail(result)}`)
      }
    },
    {
      name: 'manage_automation_trigger',
      config: {
        title: 'Get or set an automation\'s trigger',
        description: 'The trigger decides when contacts enter the automation. While the automation is draft, setting it applies immediately; once active/paused, it is staged as a draft change (see manage_automation\'s description) until merged.',
        inputSchema: {
          action: z.enum(['get', 'set']),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
          type: z.enum(TRIGGER_TYPES).optional().describe('set only.'),
          subscriberListId: z.string().optional().describe('set only - required for every trigger type.'),
          subscriberListName: z.string().optional().describe('Same as subscriberListId, by list name.'),
          segmentId: z.string().optional().describe('set only - required for enter-segment/leave-segment.'),
          segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
          property: z.string().optional().describe('set only, contact-updated - the contact field to watch.'),
          fromOperator: z.string().optional().describe('set only, contact-updated - e.g. "equals", "any". See manage_segment for the full operator list.'),
          fromValue: z.string().optional(),
          toOperator: z.string().optional(),
          toValue: z.string().optional(),
          schedule: z.enum(['daily', 'weekday', 'weekly', 'monthly', 'monthly-on-the-nth']).optional().describe('set only, time-based.'),
          time: z.string().optional().describe('set only, time-based - "HH:MM", 24h. Defaults to 09:00.'),
          dayOf: z.union([z.string(), z.array(z.string())]).optional().describe('set only, time-based - required for weekly/monthly/monthly-on-the-nth.'),
          nthOf: z.number().optional().describe('set only, time-based monthly-on-the-nth - which occurrence (e.g. 2 for "the 2nd Tuesday").'),
          runOnce: z.boolean().optional().describe('set only - whether a contact who already ran this automation before can enter it again the next time the trigger matches (false), or only ever enters once, forever (true, the default). Has no effect on time-based triggers, which always run on schedule for every matching contact regardless of this setting.'),
          confirm: z.boolean().optional().describe(`set only. ${CONFIRM_DESCRIPTION}`)
        }
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'get') {
          const automation = await client.get(`/automations/${automationId}`)
          return textResult(formatTrigger(automation.trigger))
        }

        const { result: preview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'setting a new trigger for this automation (changes when contacts enter it going forward)' })
        if (preview) {
          return preview
        }

        const trigger = await buildTriggerFromArgs({ resolveIdOptional, args })

        const result = await client.patch(`/automations/${automationId}/trigger`, trigger)
        const staged = result.draftTrigger ? ' (staged as a draft change - not live until merged)' : ''
        return textResult(`Set trigger${staged}:\n${formatTrigger(result.draftTrigger || result.trigger)}`)
      }
    },
    {
      name: 'manage_automation_exit_criteria',
      config: {
        title: 'Get, set, or clear an automation\'s exit criteria',
        description: 'Exit criteria removes a contact from the automation mid-flow when it becomes true, independent of where they are in the sequence. Same draft-vs-live staging rule as the trigger.',
        inputSchema: {
          action: z.enum(['get', 'set', 'clear']),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
          property: z.string().optional().describe('set only - the contact field to compare, used with operator/value. Not used for the is-opened/is-clicked/is-not-opened/is-not-clicked operators, or when segmentId/excludeUnengaged/leaveSegment is set.'),
          operator: z.enum(CONDITION_OPERATORS).optional().describe('set only. Most operators (equals, contains, greater-than, has-tag, etc.) compare the contact\'s "property" field against "value". is-opened/is-clicked/is-not-opened/is-not-clicked are different and do NOT use property: they check whether the contact opened/clicked one specific email sent earlier in this automation run - set "value" to that email\'s emailId (from a send-email/notify node\'s emailId field - see manage_automation "get"). is-clicked/is-not-clicked can be narrowed further to one link via "link". Ignored if segmentId/excludeUnengaged/leaveSegment is set instead.'),
          value: z.any().optional().describe('set only. For is-opened/is-clicked/is-not-opened/is-not-clicked: the target email\'s emailId - the API rejects this if it does not match a send-email/notify node\'s emailId in this automation, so get it from a fresh manage_automation "get" rather than a stale/remembered id. For has-tag/does-not-have-tag: the tag name. Otherwise: the value to compare against "property".'),
          link: z.string().optional().describe('set only, is-clicked/is-not-clicked only - narrows the check to one specific link URL within the target email (from "value") instead of any link in it.'),
          segmentId: z.string().optional().describe('set only - exits on segment membership instead of operator/property/value/link (ignored when this is set). For a general engagement window (e.g. "opened anything in the last 7 days"), not for "opened this specific email" - use operator is-opened with value set to the email\'s id for that.'),
          segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
          excludeUnengaged: z.boolean().optional().describe('set only.'),
          leaveSegment: z.boolean().optional().describe('set only - also removes the contact from the matched segment when they exit.'),
          confirm: z.boolean().optional().describe(`set/clear only. ${CONFIRM_DESCRIPTION}`)
        }
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'get') {
          const automation = await client.get(`/automations/${automationId}`)
          return textResult(formatExitCriteria(automation.exitCriteria))
        }

        if (args.action === 'clear') {
          const { result: clearPreview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'clearing this automation\'s exit criteria (contacts will no longer be removed mid-flow by it)' })
          if (clearPreview) {
            return clearPreview
          }
          const result = await client.patch(`/automations/${automationId}/exit-criteria`, { active: false })
          return textResult(result.draftExitCriteria ? 'Staged clearing the exit criteria (not live until merged).' : 'Cleared the exit criteria.')
        }

        const { result: setPreview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'setting exit criteria for this automation (contacts already in it may be removed once it matches)' })
        if (setPreview) {
          return setPreview
        }

        const segmentId = await resolveIdOptional({ id: args.segmentId, name: args.segmentName, resourcePath: '/segments', filterField: 'name', label: 'segment' })
        const exitCriteria = { active: true, property: conditionProperty(args), operator: args.operator, value: args.value, link: args.link, segmentId, excludeUnengaged: args.excludeUnengaged, leaveSegment: args.leaveSegment }

        const result = await client.patch(`/automations/${automationId}/exit-criteria`, exitCriteria)
        const staged = result.draftExitCriteria ? ' (staged as a draft change - not live until merged)' : ''
        return textResult(`Set exit criteria${staged}:\n${formatExitCriteria(result.draftExitCriteria || result.exitCriteria)}`)
      }
    },
    {
      name: 'manage_automation_node',
      config: {
        title: 'Add, update, delete, or restore a step in an automation\'s sequence',
        description: 'Steps run in order top to bottom. Use manage_automation (action "get") first to see the current sequence and every node\'s id - branch sub-conditions are addressable the same way, by their own id. send-email/notify content (subject, body, etc.) is normally set separately via manage_automation_email_content, once the step has an emailId - EXCEPT for a send-email/notify step just added to an automation that is already active/paused: it has no emailId yet (one is only created when the draft is merged), so its initial content must be set here instead - action "update", nodeId + nodeType set to "send-email"/"notify", using the subject/previewText/bodyType/body/senderIdentityId/replyTo/feeds fields below (staged, then finalized into a real emailId by merge_automation_draft). Deleting a step on an active/paused automation only stages it for removal (shown as "[PENDING DELETION]" in manage_automation\'s output) until the draft is merged - use "restore" to undo that before merging.',
        inputSchema: {
          action: z.enum(['add', 'update', 'delete', 'restore']),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
          nodeId: z.string().optional().describe('update/delete/restore only - the node (or branch sub-condition) to change, from a prior get/add.'),
          prevNodeId: z.string().optional().describe('add only - insert immediately after this existing node\'s id. Omit to insert as the very first step.'),
          nodeType: z.enum(NODE_TYPES).optional().describe('required for add; only needed for update if changing a send-email/notify node (so its content-handling applies) or genuinely changing the node\'s type. "condition" is special and only valid for add: it does NOT add a top-level step - instead set prevNodeId to an EXISTING branch node\'s own id, and it appends one more arm/branch to that branch (branches start with two by default, e.g. "if X" / "else"). The new arm\'s own condition is set via property/operator/value/segmentId/link/excludeUnengaged below, same fields as a top-level filter-audience node. This is unrelated to the "condition" boolean field below, which is for updating/deleting an arm that already exists.'),
          duration: z.number().optional().describe('delay.'),
          durationType: z.enum(['immediately', 'minute', 'hour', 'day', 'wait-until-time', 'wait-until-day', 'wait-until-weekday']).optional().describe('delay.'),
          waitUntilTime: z.string().optional().describe('delay, "HH:MM" 24h - required for wait-until-time/wait-until-day.'),
          waitUntilDay: z.array(z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])).min(1).optional().describe('delay wait-until-day - one or more days; waits for whichever comes first (e.g. ["monday", "thursday"] on a Tuesday waits until Thursday). Today never counts, it rolls to next week.'),
          property: z.string().optional().describe('filter-audience / set-value / branch condition - the contact field to compare, used with operator/value. Not used (and ignored) for the is-opened/is-clicked/is-not-opened/is-not-clicked operators, or when segmentId is set.'),
          operator: z.enum(CONDITION_OPERATORS).optional().describe('filter-audience / branch condition. Most operators (equals, contains, greater-than, has-tag, etc.) compare the contact\'s "property" field against "value". is-opened/is-clicked/is-not-opened/is-not-clicked are different and do NOT use property: they check whether the contact opened/clicked one specific email sent earlier in THIS SAME automation run - set "value" to that email\'s emailId (from an earlier send-email/notify node\'s emailId field - see manage_automation "get"), not a segment or a contact field. is-clicked/is-not-clicked can be narrowed further to one link via "link". This whole operator/property/value/link group is ignored if segmentId is set instead (segment membership is checked there, which is timeframe-based engagement like "opened in the last N days", not tied to one specific email).'),
          value: z.any().optional().describe('filter-audience / set-value / branch condition. For is-opened/is-clicked/is-not-opened/is-not-clicked: the target email\'s emailId (from an earlier send-email/notify node in this automation) - the API rejects this if it does not match a send-email/notify node\'s emailId in this automation, so get it from a fresh manage_automation "get" rather than a stale/remembered id. For has-tag/does-not-have-tag: the tag name. Otherwise: the value to compare against "property".'),
          link: z.string().optional().describe('filter-audience / branch condition, is-clicked/is-not-clicked only - narrows the check to one specific link URL within the target email (from "value") instead of any link in it.'),
          segmentId: z.string().optional().describe('filter-audience / branch condition - filters/branches on segment membership instead of operator/property/value/link, which are ignored when this is set. Use this for general engagement windows (e.g. "opened anything in the last 7 days") or audience segments, not for "opened this specific email" - use operator is-opened with value set to the email\'s id for that.'),
          segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
          excludeUnengaged: z.boolean().optional().describe('filter-audience / notify / branch condition.'),
          condition: z.boolean().optional().describe('Set true when updating a branch\'s own sub-condition (targeted by nodeId) rather than a top-level node - uses property/operator/value/segmentId/excludeUnengaged above.'),
          addValue: z.array(z.string()).optional().describe('manage-tags.'),
          removeValue: z.array(z.string()).optional().describe('manage-tags.'),
          subscriberListId: z.string().optional().describe('notify - required for this node to activate/merge successfully, even if only using "emails" for extra recipients (optional at add/update time, but the automation will fail validation without it once you try to go live).'),
          subscriberListName: z.string().optional().describe('Same as subscriberListId, by list name.'),
          emails: z.array(z.string()).optional().describe('notify - extra recipient addresses beyond the contact.'),
          url: z.string().optional().describe('webhook.'),
          method: z.enum(['POST', 'GET', 'PUT', 'PATCH']).optional().describe('webhook.'),
          headers: z.record(z.string()).optional().describe('webhook.'),
          includeContactData: z.boolean().optional().describe('webhook.'),
          subject: z.string().optional().describe('update only, send-email/notify - see this tool\'s description for when this applies instead of manage_automation_email_content.'),
          previewText: z.string().optional().describe('update only, send-email/notify - inbox preview text.'),
          bodyType: z.enum(['html', 'text']).optional().describe('update only, send-email/notify. Omit to keep using the visual (Chamaileon) editor.'),
          body: z.string().optional().describe(`update only, send-email/notify - HTML/text content (a Handlebars template string, supports {{unsubscribeLink}} and feed loops), only when bodyType is set. To upload a visual (Chamaileon) editor JSON, use manage_automation_email_content. ${CONTACT_MERGE_TAGS}`),
          senderIdentityId: z.string().optional().describe('update only, send-email/notify.'),
          replyTo: z.string().optional().describe('update only, send-email/notify.'),
          trackOpens: z.boolean().optional().describe('Defaults to true. Set false to stop adding the open-tracking pixel to this email (opens are not recorded). Update only, send-email.'),
          trackClicks: z.boolean().optional().describe('Defaults to true. Set false to send links as-is instead of through the click tracker (clicks are not recorded). Update only, send-email.'),
          feeds: FEED_SCHEMA.describe('update only, send-email/notify - RSS/Atom/JSON feeds pulled into the body at send time.'),
          confirm: z.boolean().optional().describe(`add/update/delete only. ${CONFIRM_DESCRIPTION}`)
        }
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'restore') {
          const result = await client.put(`/automations/${automationId}/node/${args.nodeId}`, { pendingDeletion: false, emailDeleted: false })
          return textResult(`Restored the step (undid the pending deletion):\n\n${formatAutomationDetail(result)}`)
        }

        if (args.action === 'delete') {
          const { result: deletePreview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'deleting this step from the automation\'s sequence (if the automation is live/paused, this only stages the removal until merged)' })
          if (deletePreview) {
            return deletePreview
          }
          const result = await client.del(`/automations/${automationId}/node/${args.nodeId}`)
          const staged = result.status !== 'draft' && result.draftSequence
          return textResult(`${staged ? 'Flagged the step for deletion (staged in the draft - not applied until merge_automation_draft)' : 'Deleted the step'}:\n\n${formatAutomationDetail(result)}`)
        }

        if (args.action === 'add' && args.nodeType === 'condition' && !args.prevNodeId) {
          return textResult('nodeType "condition" adds an arm to an EXISTING branch node, so prevNodeId is required - set it to that branch node\'s own id (from manage_automation "get").')
        }

        if (args.action === 'add' && args.nodeType === 'branch' && [args.property, args.operator, args.value, args.segmentId, args.segmentName, args.link, args.excludeUnengaged].some(v => v !== undefined)) {
          return textResult('property/operator/value/segmentId/link/excludeUnengaged have no effect when adding a branch - a fresh branch always starts with two default arms ("any") with no id to target yet. Add the branch with just nodeType "branch" (plus prevNodeId if needed), then configure each arm with a follow-up manage_automation_node update (condition: true, targeting one of the two returned arm ids) or add a third arm with nodeType "condition".')
        }

        const verb = args.action === 'add' ? 'adding a new step to this automation\'s sequence' : 'updating this step in the automation\'s sequence'
        const { result: preview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb })
        if (preview) {
          return preview
        }

        const segmentId = await resolveIdOptional({ id: args.segmentId, name: args.segmentName, resourcePath: '/segments', filterField: 'name', label: 'segment' })
        const subscriberListId = await resolveIdOptional({ id: args.subscriberListId, name: args.subscriberListName, resourcePath: '/subscriber-lists', filterField: 'name', label: 'subscriber list' })

        // A branch arm's own filter criteria live nested under .condition, both when updating an existing
        // arm (the "condition" boolean flag) and when adding a new one (nodeType "condition" - see its
        // description above) - everything else (a top-level node of any other type) is flat.
        const nestUnderCondition = args.condition || args.nodeType === 'condition'
        const fields = nestUnderCondition
          ? { condition: { property: conditionProperty(args), operator: args.operator, value: args.value, link: args.link, segmentId, excludeUnengaged: args.excludeUnengaged } }
          : { duration: args.duration, durationType: args.durationType, waitUntilTime: args.waitUntilTime, waitUntilDay: args.waitUntilDay, property: conditionProperty(args), operator: args.operator, value: args.value, link: args.link, segmentId, excludeUnengaged: args.excludeUnengaged, addValue: args.addValue, removeValue: args.removeValue, subscriberListId, emails: args.emails, url: args.url, method: args.method, headers: args.headers, includeContactData: args.includeContactData }
        const body = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
        if (args.nodeType) {
          body.type = args.nodeType
        }

        // Only meaningful on update, targeting a send-email/notify node that has no emailId yet (see this
        // tool's description) - the API expects these under these exact raw names, distinct from how
        // manage_automation_email_content names them (document not body, senderIdentity not senderIdentityId,
        // emailType not bodyType - "type" is already the node's own type here).
        if (args.action === 'update') {
          if (args.subject !== undefined) {
            body.subject = args.subject
          }
          if (args.previewText !== undefined) {
            body.previewText = args.previewText
          }
          if (args.bodyType) {
            body.emailType = args.bodyType
          }
          if (args.body !== undefined) {
            body.document = args.body
          }
          if (args.senderIdentityId) {
            body.senderIdentity = args.senderIdentityId
          }
          if (args.replyTo !== undefined) {
            body.replyTo = args.replyTo
          }
          if (args.trackOpens !== undefined) {
            body.trackOpens = args.trackOpens
          }
          if (args.trackClicks !== undefined) {
            body.trackClicks = args.trackClicks
          }
          if (args.feeds !== undefined) {
            body.feeds = args.feeds
          }
        }

        if (args.action === 'add') {
          if (args.prevNodeId) {
            body.prevNodeId = args.prevNodeId
          }
          const result = await client.post(`/automations/${automationId}/node`, body)
          return textResult(`Added the step:\n\n${formatAutomationDetail(result)}`)
        }

        const result = await client.put(`/automations/${automationId}/node/${args.nodeId}`, body)
        return textResult(`Updated the step:\n\n${formatAutomationDetail(result)}`)
      }
    },
    {
      name: 'manage_automation_email_content',
      config: {
        title: 'List, get or update a send-email/notify step\'s email content',
        description: 'Every send-email/notify node has a companion email document (subject, body, etc.), addressed by its own emailId - visible on the node in manage_automation\'s "get" output. "list" shows every email in the automation with the step that sends it. For how an email is performing, use get_automation_stats.',
        inputSchema: {
          action: z.enum(['list', 'get', 'update']),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
          emailId: z.string().optional().describe('get/update, required - from the send-email/notify node\'s emailId field (or from "list").'),
          subject: z.string().optional().describe('update only.'),
          previewText: z.string().optional().describe('update only - inbox preview text, meaningfully affects open rates.'),
          bodyType: z.enum(['html', 'text']).optional().describe('update only.'),
          body: z.string().optional().describe(`update only - HTML/text content (a Handlebars template string, supports {{unsubscribeLink}} and feed loops). For the visual (Chamaileon) editor, use chamaileonJsonPath/chamaileonJson instead. ${CONTACT_MERGE_TAGS}`),
          ...chamaileonInputSchema,
          ...chamaileonOutputSchema,
          senderIdentityId: z.string().optional().describe('update only.'),
          replyTo: z.string().optional().describe('update only.'),
          trackOpens: z.boolean().optional().describe('Defaults to true. Set false to stop adding the open-tracking pixel to this email (opens are not recorded). Update only.'),
          trackClicks: z.boolean().optional().describe('Defaults to true. Set false to send links as-is instead of through the click tracker (clicks are not recorded). Update only.'),
          feeds: FEED_SCHEMA.describe('update only - replaces the full feeds list. RSS/Atom/JSON feeds pulled into this email\'s body at send time (see the "body" field for how to reference a feed\'s variableName from the template). In a visual (Chamaileon) document, use it as a loop element\'s expression, e.g. news.item limit=5.'),
          confirm: z.boolean().optional().describe(`update only. ${CONFIRM_DESCRIPTION}`)
        }
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'list') {
          const [automation, emails] = await Promise.all([
            client.get(`/automations/${automationId}`),
            client.get(`/automations/${automationId}/email`, { limit: 30 })
          ])
          if (emails.count === 0) {
            return textResult('This automation has no emails yet.')
          }
          const lines = emails.items.map(email => `- "${email.subject || '(no subject yet)'}" (emailId ${email._id}) - ${findEmailStepLabel(automation, email._id)}`)
          return textResult(`${emails.count} email(s):\n${lines.join('\n')}${emails.count > emails.items.length ? '\n(more not shown)' : ''}`)
        }

        if (!args.emailId) {
          return textResult(`emailId is required for "${args.action}" - use action "list" to see this automation's emails.`)
        }

        if (args.action === 'get') {
          const email = await client.get(`/automations/${automationId}/email/${args.emailId}`)
          const type = email.type || 'chamaileon'
          const feeds = email.feeds?.length ? `\nFeeds: ${email.feeds.map(f => `${f.variableName} (${f.feedType}, ${f.url})`).join(', ')}` : ''
          return textResult(`"${email.subject || '(no subject yet)'}" (id ${email._id})\nPreview text: ${email.previewText || '(none)'}\nType: ${type}
Open tracking: ${email.trackOpens !== false ? 'on' : 'off'}
Click tracking: ${email.trackClicks !== false ? 'on' : 'off'}${type === 'chamaileon' ? '' : `\nBody:\n${email.document}`}${feeds}${await writeChamaileonDocument(email.document, args)}`)
        }

        const chamaileonDocument = await readChamaileonDocument(args)
        const unsubscribeWarning = missingUnsubscribeWarning(chamaileonDocument)
        const { result: preview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'updating this step\'s email content (subject, body, etc.)' })
        if (preview) {
          return textResult(preview.content[0].text + unsubscribeWarning)
        }

        const body = {}
        if (args.subject !== undefined) {
          body.subject = args.subject
        }
        if (args.previewText !== undefined) {
          body.previewText = args.previewText
        }
        if (args.bodyType) {
          body.type = args.bodyType
        }
        if (args.body !== undefined) {
          body.document = args.body
        }
        if (args.senderIdentityId) {
          body.senderIdentity = args.senderIdentityId
        }
        if (args.replyTo !== undefined) {
          body.replyTo = args.replyTo
        }
        if (args.trackOpens !== undefined) {
          body.trackOpens = args.trackOpens
        }
        if (args.trackClicks !== undefined) {
          body.trackClicks = args.trackClicks
        }
        if (args.feeds !== undefined) {
          body.feeds = args.feeds
        }
        if (chamaileonDocument) {
          body.type = 'chamaileon'
          body.document = chamaileonDocument
        }

        const result = await client.patch(`/automations/${automationId}/email/${args.emailId}`, body)
        if (result.automationId === undefined) {
          return textResult(`Staged the email content change (not live until merged):\n\n${formatAutomationDetail(result)}${unsubscribeWarning}`)
        }
        return textResult(`Updated email content:\n"${result.subject}" (id ${result._id})${unsubscribeWarning}`)
      }
    },
    {
      name: 'manage_automation_running_contacts',
      config: {
        title: 'See or remove contacts currently running through an automation',
        description: '"counts" shows how many contacts are currently sitting at each step, named by position and what the step does (running, or waiting at a delay step - completed/errored runs are never counted). "list" drills down to the actual contacts at one specific step, with when each waiting contact continues (UTC). "exclude" removes contacts from the automation: their running or waiting runs are stopped and get no further steps (they can still enter again later if the trigger fires again). exclude cannot be undone and requires confirm: true.',
        inputSchema: {
          action: z.enum(['counts', 'list', 'exclude']),
          emails: z.array(z.string()).optional().describe('exclude only, required - contact email addresses to remove from the automation, matched exactly.'),
          confirm: z.boolean().optional().describe('exclude only. Set to true only after telling the user which contacts will be removed from which automation and getting their explicit go-ahead. Omit to get a preview without changing anything.'),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
          nodeId: z.string().optional().describe('list only, required - a step\'s own id (from manage_automation "get"), or the literal "trigger" for contacts already enrolled but not yet at any step.'),
          limit: z.number().optional().describe('list only - max contacts to return, capped at 30. Defaults to 10.'),
          skip: z.number().optional().describe('list only - for pagination, once you know there are more than fit in one page.')
        }
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'counts') {
          const [counts, automation] = await Promise.all([
            client.get(`/automations/${automationId}/running-nodes`),
            client.get(`/automations/${automationId}`)
          ])
          const entries = Object.entries(counts)
          if (entries.length === 0) {
            return textResult('No contacts are currently running or waiting in this automation.')
          }
          const labels = Object.fromEntries(listSteps(automation.sequence).map(step => [step.node._id, step.label]))
          const lines = entries.map(([nodeId, count]) => {
            if (nodeId === 'undefined' || nodeId === 'null') {
              return `- Trigger, not at a step yet (nodeId "trigger"): ${count} contact(s)`
            }
            return `- ${labels[nodeId] || 'Step no longer in the live sequence'} (nodeId ${nodeId}): ${count} contact(s)`
          })
          return textResult(`Currently running/waiting, by step (use action "list" with a nodeId to see who they are):\n${lines.join('\n')}`)
        }

        if (args.action === 'exclude') {
          if (!args.emails?.length) {
            return textResult('emails is required for "exclude" - the contact email addresses to remove from this automation.')
          }
          if (!args.confirm) {
            const automation = await client.get(`/automations/${automationId}`)
            return textResult(`Not yet applied - this would stop the running/waiting runs of ${args.emails.join(', ')} in automation "${automation.name}" (id ${automation._id}). They get no further steps and this cannot be undone. Call again with confirm: true once the user has agreed.`)
          }
          const result = await client.post(`/automations/${automationId}/exclude-contacts`, { emails: args.emails })
          if (result.excluded === 0) {
            return textResult('None of these contacts are currently running or waiting in this automation - nothing changed.')
          }
          return textResult(`Removed ${result.excluded} running/waiting run(s) from the automation.`)
        }

        if (!args.nodeId) {
          return textResult('nodeId is required for "list" - a step\'s own id from manage_automation "get", or "trigger" for contacts not yet at any step.')
        }
        const result = await client.get(`/automations/${automationId}/running-nodes/${args.nodeId}`, { limit: args.limit, skip: args.skip })
        if (result.count === 0) {
          return textResult('No contacts are currently at this step.')
        }
        const lines = result.items.map(item => `${item.contactId?.email || item.contactId?._id || item.contactId} (${formatRunningStatus(item)})`).join('\n')
        return textResult(`${result.count} contact(s) at this step:\n${lines}${result.count > result.items.length ? '\n(more not shown - pass skip to page through the rest)' : ''}`)
      }
    },
    {
      name: 'get_automation_stats',
      config: {
        title: 'Get automation stats',
        description: 'Read-only. "overview": how many contacts have gone through the automation (active/completed/errored) plus sends/opens/clicks/bounces/complaints for each of its emails and in total. "email": the same stats for one email, or with interval + metric an hourly/daily/weekly/monthly breakdown (the same data as the app\'s stats chart). "recipients": who received one email and whether they opened/clicked/bounced/unsubscribed. For which step contacts are at right now, use manage_automation_running_contacts.',
        inputSchema: {
          action: z.enum(['overview', 'email', 'recipients']),
          automationId: z.string().optional(),
          automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
          emailId: z.string().optional().describe('email/recipients, required - from the send-email/notify node\'s emailId, or from the overview.'),
          from: z.string().optional().describe('overview/email - only count email events on or after this date (ISO 8601). Contact counts are always all-time. Range max 366 days.'),
          to: z.string().optional().describe('overview/email - only count email events on or before this date (ISO 8601).'),
          ...timelineInputSchema,
          email: z.string().optional().describe('recipients - filter to a single recipient email address.'),
          status: z.enum(['scheduled', 'being-sent', 'sent', 'failed']).optional().describe('recipients.'),
          opened: z.boolean().optional().describe('recipients - did/did not open this email.'),
          clicked: z.boolean().optional().describe('recipients - did/did not click a link in this email.'),
          bounced: z.boolean().optional().describe('recipients.'),
          validationFailed: z.boolean().optional().describe('recipients - SES Auto Validation skipped the send as likely undeliverable.'),
          unsubscribed: z.boolean().optional().describe('recipients - unsubscribed via this email\'s link.'),
          limit: z.number().optional().describe('recipients - max per page. Defaults to 10, capped at 30.'),
          skip: z.number().optional().describe('recipients - for pagination.')
        }
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })
        const range = {}
        if (args.from) {
          range.from = args.from
        }
        if (args.to) {
          range.to = args.to
        }

        if (args.action === 'overview') {
          const [stats, automation] = await Promise.all([
            client.get(`/automations/${automationId}/stats`, range),
            client.get(`/automations/${automationId}`)
          ])
          const { contacts, totals, emails } = stats
          const lines = [
            `"${automation.name}" (id ${automation._id}) - status: ${automation.status}`,
            `Contacts: ${contacts.total} total - ${contacts.active} active (running or waiting), ${contacts.completed} completed, ${contacts.error} errored`
          ]
          if (emails.length === 0) {
            lines.push('No emails in this automation yet.')
          } else {
            lines.push(`All emails: ${formatEmailStats(totals)}`)
            lines.push('Per email:')
            emails.forEach(email => {
              lines.push(`- "${email.subject || '(no subject yet)'}" (emailId ${email.emailId}, ${findEmailStepLabel(automation, email.emailId)}): ${formatEmailStats(email)}`)
            })
          }
          return textResult(lines.join('\n'))
        }

        if (!args.emailId) {
          return textResult(`emailId is required for "${args.action}" - use action "overview" to see this automation's emails.`)
        }

        if (args.action === 'email') {
          if (args.interval || args.metric) {
            const timeline = await client.get(`/automations/${automationId}/email/${args.emailId}/stats`, buildStatsQuery(args))
            return textResult(`emailId ${args.emailId} - ${formatTimeline(timeline)}`)
          }
          const stats = await client.get(`/automations/${automationId}/email/${args.emailId}/stats`, range)
          return textResult(`Stats for emailId ${args.emailId}: ${formatEmailStats(stats)}`)
        }

        const filter = {}
        for (const field of ['email', 'status', 'opened', 'clicked', 'bounced', 'validationFailed', 'unsubscribed']) {
          if (args[field] !== undefined) {
            filter[field] = args[field]
          }
        }
        const query = { limit: args.limit, skip: args.skip }
        if (Object.keys(filter).length) {
          query.filter = filter
        }
        const result = await client.get(`/automations/${automationId}/email/${args.emailId}/recipients`, query)
        if (result.count === 0) {
          return textResult('No recipients match.')
        }
        const lines = result.items.map(r => {
          const flags = ['bounced', 'validationFailed', 'complained', 'unsubscribed', 'paused', 'subscribed', 'resubscribed'].filter(f => r[f]).join(', ')
          return `${r.email} - ${r.status}${r.sentAt ? ` at ${r.sentAt}` : ''}, ${r.opens || 0} opens, ${r.clicks || 0} clicks${flags ? ` (${flags})` : ''}`
        })
        const shownSoFar = (args.skip || 0) + result.items.length
        const more = shownSoFar < result.count ? ` (${result.count - shownSoFar} more - pass skip=${shownSoFar} for the next page)` : ''
        return textResult(`${result.count} recipient(s) total, showing ${result.items.length}${more}:\n${lines.join('\n')}`)
      }
    },
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'activate_automation',
      title: 'Activate',
      pastTense: 'Activated automation',
      verb: 'activating this automation (it will go live and start triggering for matching contacts)',
      description: 'Makes a draft automation live, or re-validates and re-activates one that was paused. Validates the trigger and full sequence first - if anything is invalid, nothing changes and the specific problems are reported instead. Requires confirm: true (see its description).',
      path: '/activate'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'merge_automation_draft',
      title: 'Merge draft changes',
      pastTense: 'Merged the staged draft into the live automation',
      verb: 'merging staged draft changes into this live automation (every contact currently mid-automation is moved onto the new sequence from their current position)',
      description: 'Only meaningful when the automation is active/paused and has staged draft changes (trigger/exit-criteria/node edits made after it went live) - see the "Draft changes staged" section in manage_automation\'s "get" output. Validates the same way as activate_automation. Requires confirm: true.',
      path: '/merge-draft'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'discard_automation_draft',
      title: 'Discard draft changes',
      pastTense: 'Discarded the staged draft',
      verb: 'discarding the staged draft changes below (the live, running automation is not affected, but the staged edits are permanently lost)',
      description: 'Drops any staged trigger/exit-criteria/node edits without touching what is actually live. Requires confirm: true.',
      path: '/discard-draft'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'pause_automation',
      title: 'Pause',
      pastTense: 'Paused automation',
      verb: 'pausing this automation (it stops processing steps for contacts already in it, and stops accepting new ones, until resumed)',
      description: 'Requires confirm: true.',
      path: '/pause'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'resume_automation',
      title: 'Resume',
      pastTense: 'Resumed automation',
      verb: 'resuming this paused automation',
      description: 'Re-validates the same way as activate_automation, since the automation\'s configuration may have changed while paused. Requires confirm: true.',
      path: '/resume'
    })
  ]
}
