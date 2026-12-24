import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { formatAutomationDetail, formatAutomationSummaryLine, formatTrigger, formatExitCriteria, listSteps, formatEmailStats } from './automationFormat.js'
import { timelineInputSchema, buildStatsQuery, formatTimeline } from './statsTimeline.js'
import { CONTACT_MERGE_TAGS } from './mergeTags.js'
import { chamaileonInputSchema, chamaileonOutputSchema, missingUnsubscribeWarning, readChamaileonDocument, writeChamaileonDocument } from '../helpers/chamaileonDocument.js'
import { splitTool } from './splitTool.js'
import { countSkippedByValidation } from '../helpers/validationCount.js'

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

const CONFIRM_DESCRIPTION = 'Set to true only after showing the user the automation\'s full current state (via get_automation) and getting their explicit go-ahead - never infer confirmation from conversational tone. Omit or leave false to preview what this action would do without applying it.'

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

// Shared by create_automation and set_automation_trigger, so the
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

async function getListNames (client, triggers) {
  const ids = [...new Set(triggers.map(trigger => trigger?.subscriberListId).filter(Boolean))]
  const lists = await Promise.all(ids.map(async id => {
    try {
      return await client.get(`/subscriber-lists/${id}`)
    } catch {
      return null
    }
  }))
  return Object.fromEntries(ids.map((id, index) => [id, lists[index]?.name]))
}

async function describeAutomation (client, automation) {
  return formatAutomationDetail(automation, await getListNames(client, [automation.trigger, automation.draftTrigger]))
}

// Shared by every lifecycle tool below (activate/merge/discard/pause/resume) and by delete_automation
// action: fetches the automation and, unless confirm:true was passed, returns a side-effect-free preview built
// from the exact same formatter a "get" call would show - so a model that calls this without confirm still can't
// cause a mutation, and has everything it needs to summarize the automation to the user before calling again.
async function previewUnlessConfirmed ({ client, resolveIdOrRequired, id, name, confirm, verb }) {
  const automationId = await resolveAutomationId({ resolveIdOrRequired, id, name })
  const automation = await client.get(`/automations/${automationId}`)
  if (!confirm) {
    return {
      automationId,
      result: textResult(`Not yet applied - ${verb} requires confirmation. Here is the automation's current full state:\n\n${await describeAutomation(client, automation)}\n\nCall this tool again with confirm: true once the user has reviewed this and agreed.`)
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
        return textResult(`Validation failed - nothing was changed:\n\n${await describeAutomation(client, result)}`)
      }
      const warning = result.runningAutomationUpdateFailures
        ? `\n\nWarning: ${result.runningAutomationUpdateFailures} contact(s) already in this automation failed to update to the new sequence - they may still be on the old one.`
        : ''
      return textResult(`${pastTense}:\n\n${await describeAutomation(client, result)}${warning}`)
    }
  }
}

export function createAutomationTools ({ client, resolveIdOrRequired, resolveIdOptional }) {
  const pick = (...keys) => Object.fromEntries(keys.map(key => [key, true]))
  const automation = pick('automationId', 'automationName')
  return [
    ...splitTool({
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('The automation to get/update/delete, by name - looked up automatically. Provide this if you do not already have the id.'),
        name: z.string().optional(),
        basedOnId: z.string().optional().describe('Duplicate an existing automation (its trigger and full sequence) as the starting point instead of specifying trigger fields below. The new automation always starts in "draft" status regardless of the source\'s status.'),
        basedOnName: z.string().optional().describe('Same as basedOnId, by the source automation\'s name.'),
        type: z.enum(TRIGGER_TYPES).optional().describe('When not using basedOnId/basedOnName - required. The trigger type.'),
        subscriberListId: z.string().optional().describe('Without basedOnId/basedOnName: required, the trigger\'s subscriber list. With basedOnId/basedOnName: optional, overrides the duplicated trigger\'s subscriber list to clone the automation onto a different list.'),
        subscriberListName: z.string().optional().describe('Same as subscriberListId, by list name.'),
        segmentId: z.string().optional().describe('When not using basedOnId/basedOnName - required for enter-segment/leave-segment.'),
        segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
        property: z.string().optional().describe('When not using basedOnId/basedOnName, contact-updated - the contact field to watch.'),
        fromOperator: z.string().optional().describe('When not using basedOnId/basedOnName, contact-updated - e.g. "equals", "any". See create_segment for the full operator list.'),
        fromValue: z.string().optional(),
        toOperator: z.string().optional(),
        toValue: z.string().optional(),
        schedule: z.enum(['daily', 'weekday', 'weekly', 'monthly', 'monthly-on-the-nth']).optional().describe('When not using basedOnId/basedOnName, time-based.'),
        time: z.string().optional().describe('When not using basedOnId/basedOnName, time-based - "HH:MM", 24h. Defaults to 09:00.'),
        dayOf: z.union([z.number(), z.array(z.number())]).optional().describe('When not using basedOnId/basedOnName, time-based - required for weekly/monthly/monthly-on-the-nth, numbers only: weekly - an array of weekdays (0 = Sunday, 1 = Monday ... 6 = Saturday); monthly - the day of the month (1-31); monthly-on-the-nth - one weekday (0-6).'),
        nthOf: z.number().optional().describe('When not using basedOnId/basedOnName, time-based monthly-on-the-nth - which occurrence: 1-4 (e.g. 2 for "the 2nd Tuesday"), or -1 for the last one.'),
        runOnce: z.boolean().optional().describe('When not using basedOnId/basedOnName - whether a contact who already ran this automation before can enter it again the next time the trigger matches (false), or only ever enters once, forever (true, the default). Has no effect on time-based triggers, which always run on schedule for every matching contact regardless of this setting.'),
        confirm: z.boolean().optional().describe(CONFIRM_DESCRIPTION)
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
              return textResult('A trigger is required to create an automation. Either provide basedOnId/basedOnName to duplicate one, or provide "type" (contact-added, contact-updated, enter-segment, leave-segment, time-based) plus the fields it needs - see create_automation\'s schema for the full list.')
            }
            body.trigger = await buildTriggerFromArgs({ resolveIdOptional, args })
          }
          const result = await client.post('/automations', body)
          return textResult(`Created automation:\n\n${await describeAutomation(client, result)}`)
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
          return textResult(await describeAutomation(client, automation))
        }

        const result = await client.patch(`/automations/${automationId}`, { name: args.name })
        return textResult(`Renamed automation:\n\n${await describeAutomation(client, result)}`)
      }
    }, [
      {
        name: 'list_automations',
        title: 'List automations',
        description: 'Lists the project\'s automations with their status and trigger. Automations are bluefox.email\'s visual workflow builder: a trigger plus a sequence of steps (delay, send email, filter/branch on audience, set a value, manage tags, call a webhook).',
        fixed: { action: 'list' }
      },
      {
        name: 'get_automation',
        title: 'Get automation',
        description: 'Shows one automation in full: status, trigger, exit criteria, every step with its id (send-email/notify steps show their emailId), and any staged draft changes.',
        fixed: { action: 'get' },
        params: automation
      },
      {
        name: 'create_automation',
        title: 'Create automation',
        description: 'Creates a draft automation. It always needs a trigger up front, either duplicated from another automation via basedOnId/basedOnName or given with the trigger fields (same as set_automation_trigger) - there is no way to create one trigger-less and set the trigger afterward. Draft automations can be edited freely and every edit applies immediately; use activate_automation to make it live.',
        fixed: { action: 'create' },
        required: ['name'],
        params: { name: 'Required - the new automation\'s name.', basedOnId: true, basedOnName: true, ...pick('type', 'subscriberListId', 'subscriberListName', 'segmentId', 'segmentName', 'property', 'fromOperator', 'fromValue', 'toOperator', 'toValue', 'schedule', 'time', 'dayOf', 'nthOf', 'runOnce') }
      },
      {
        name: 'rename_automation',
        title: 'Rename automation',
        description: 'Renames an automation.',
        fixed: { action: 'update_name' },
        required: ['name'],
        params: { ...automation, name: 'Required - the new name.' }
      },
      {
        name: 'delete_automation',
        title: 'Delete automation',
        description: 'Deletes an automation, with its email content and running-contact history. Cannot be undone. Requires confirm: true.',
        fixed: { action: 'delete' },
        params: { ...automation, confirm: true }
      }
    ]),
    ...splitTool({
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
        type: z.enum(TRIGGER_TYPES).optional(),
        subscriberListId: z.string().optional().describe('Required for every trigger type.'),
        subscriberListName: z.string().optional().describe('Same as subscriberListId, by list name.'),
        segmentId: z.string().optional().describe('Required for enter-segment/leave-segment.'),
        segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
        property: z.string().optional().describe('Contact-updated - the contact field to watch.'),
        fromOperator: z.string().optional().describe('Contact-updated - e.g. "equals", "any". See create_segment for the full operator list.'),
        fromValue: z.string().optional(),
        toOperator: z.string().optional(),
        toValue: z.string().optional(),
        schedule: z.enum(['daily', 'weekday', 'weekly', 'monthly', 'monthly-on-the-nth']).optional().describe('Time-based.'),
        time: z.string().optional().describe('Time-based - "HH:MM", 24h. Defaults to 09:00.'),
        dayOf: z.union([z.number(), z.array(z.number())]).optional().describe('Time-based - required for weekly/monthly/monthly-on-the-nth, numbers only: weekly - an array of weekdays (0 = Sunday, 1 = Monday ... 6 = Saturday); monthly - the day of the month (1-31); monthly-on-the-nth - one weekday (0-6).'),
        nthOf: z.number().optional().describe('Time-based monthly-on-the-nth - which occurrence: 1-4 (e.g. 2 for "the 2nd Tuesday"), or -1 for the last one.'),
        runOnce: z.boolean().optional().describe('Whether a contact who already ran this automation before can enter it again the next time the trigger matches (false), or only ever enters once, forever (true, the default). Has no effect on time-based triggers, which always run on schedule for every matching contact regardless of this setting.'),
        confirm: z.boolean().optional().describe(CONFIRM_DESCRIPTION)
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'get') {
          const automation = await client.get(`/automations/${automationId}`)
          return textResult(formatTrigger(automation.trigger, await getListNames(client, [automation.trigger])))
        }

        const { result: preview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'setting a new trigger for this automation (changes when contacts enter it going forward)' })
        if (preview) {
          return preview
        }

        const trigger = await buildTriggerFromArgs({ resolveIdOptional, args })

        const result = await client.patch(`/automations/${automationId}/trigger`, trigger)
        const staged = result.draftTrigger ? ' (staged as a draft change - not live until merged)' : ''
        return textResult(`Set trigger${staged}:\n${formatTrigger(result.draftTrigger || result.trigger, await getListNames(client, [result.draftTrigger || result.trigger]))}`)
      }
    }, [
      {
        name: 'get_automation_trigger',
        title: 'Get an automation\'s trigger',
        description: 'Shows the trigger that decides when contacts enter an automation.',
        fixed: { action: 'get' },
        params: automation
      },
      {
        name: 'set_automation_trigger',
        title: 'Set an automation\'s trigger',
        description: 'Replaces the trigger that decides when contacts enter an automation. While the automation is a draft this applies immediately; once it is active or paused it is staged as a draft change until merge_automation_draft. Requires confirm: true.',
        fixed: { action: 'set' },
        required: ['type'],
        params: { ...automation, ...pick('type', 'subscriberListId', 'subscriberListName', 'segmentId', 'segmentName', 'property', 'fromOperator', 'fromValue', 'toOperator', 'toValue', 'schedule', 'time', 'dayOf', 'nthOf', 'runOnce'), confirm: true }
      }
    ]),
    ...splitTool({
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
        property: z.string().optional().describe('The contact field to compare, used with operator/value. Not used for the is-opened/is-clicked/is-not-opened/is-not-clicked operators, or when segmentId/excludeUnengaged/leaveSegment is set.'),
        operator: z.enum(CONDITION_OPERATORS).optional().describe('Most operators (equals, contains, greater-than, has-tag, etc.) compare the contact\'s "property" field against "value". is-opened/is-clicked/is-not-opened/is-not-clicked are different and do NOT use property: they check whether the contact opened/clicked one specific email sent earlier in this automation run - set "value" to that email\'s emailId (from a send-email/notify node\'s emailId field - see get_automation). is-clicked/is-not-clicked can be narrowed further to one link via "link". Ignored if segmentId/excludeUnengaged/leaveSegment is set instead.'),
        value: z.any().optional().describe('For is-opened/is-clicked/is-not-opened/is-not-clicked: the target email\'s emailId - the API rejects this if it does not match a send-email/notify node\'s emailId in this automation, so get it from a fresh get_automation rather than a stale/remembered id. For has-tag/does-not-have-tag: the tag name. Otherwise: the value to compare against "property".'),
        link: z.string().optional().describe('Is-clicked/is-not-clicked only - narrows the check to one specific link URL within the target email (from "value") instead of any link in it.'),
        segmentId: z.string().optional().describe('Exits on segment membership instead of operator/property/value/link (ignored when this is set). For a general engagement window (e.g. "opened anything in the last 7 days"), not for "opened this specific email" - use operator is-opened with value set to the email\'s id for that.'),
        segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
        excludeUnengaged: z.boolean().optional(),
        leaveSegment: z.boolean().optional().describe('With segmentId: the contact exits when they are no longer in the segment, instead of when they are in it.'),
        confirm: z.boolean().optional().describe(CONFIRM_DESCRIPTION)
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
    }, [
      {
        name: 'get_automation_exit_criteria',
        title: 'Get an automation\'s exit criteria',
        description: 'Shows an automation\'s exit criteria: the condition that removes a contact mid-flow when it becomes true, wherever they are in the sequence.',
        fixed: { action: 'get' },
        params: automation
      },
      {
        name: 'set_automation_exit_criteria',
        title: 'Set an automation\'s exit criteria',
        description: 'Sets the condition that removes a contact from the automation mid-flow when it becomes true, wherever they are in the sequence. While the automation is a draft this applies immediately; once it is active or paused it is staged as a draft change until merge_automation_draft. Requires confirm: true.',
        fixed: { action: 'set' },
        params: { ...automation, ...pick('property', 'operator', 'value', 'link', 'segmentId', 'segmentName', 'excludeUnengaged', 'leaveSegment', 'confirm') }
      },
      {
        name: 'clear_automation_exit_criteria',
        title: 'Clear an automation\'s exit criteria',
        description: 'Turns off an automation\'s exit criteria, so contacts are no longer removed mid-flow by it. While the automation is a draft this applies immediately; once it is active or paused it is staged as a draft change until merge_automation_draft. Requires confirm: true.',
        fixed: { action: 'clear' },
        params: { ...automation, confirm: true }
      }
    ]),
    ...splitTool({
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
        nodeId: z.string().optional().describe('The node (or branch sub-condition) to change, from a prior get/add.'),
        prevNodeId: z.string().optional().describe('Insert immediately after this existing node\'s id. Omit to insert as the very first step.'),
        nodeType: z.enum(NODE_TYPES).optional().describe('Required for add; only needed for update if changing a send-email/notify node (so its content-handling applies) or genuinely changing the node\'s type. "condition" is special and only valid for add: it does NOT add a top-level step - instead set prevNodeId to an EXISTING branch node\'s own id, and it appends one more arm/branch to that branch (branches start with two by default, e.g. "if X" / "else"). The new arm\'s own condition is set via property/operator/value/segmentId/link/excludeUnengaged below, same fields as a top-level filter-audience node. This is unrelated to the "condition" boolean field below, which is for updating/deleting an arm that already exists.'),
        duration: z.number().optional().describe('Delay.'),
        durationType: z.enum(['immediately', 'minute', 'hour', 'day', 'wait-until-time', 'wait-until-day', 'wait-until-weekday']).optional().describe('Delay.'),
        waitUntilTime: z.string().optional().describe('Delay, "HH:MM" 24h - required for wait-until-time/wait-until-day.'),
        waitUntilDay: z.array(z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])).min(1).optional().describe('Delay wait-until-day - one or more days; waits for whichever comes first (e.g. ["monday", "thursday"] on a Tuesday waits until Thursday). Today never counts, it rolls to next week.'),
        property: z.string().optional().describe('Filter-audience / set-value / branch condition - the contact field to compare, used with operator/value. Not used (and ignored) for the is-opened/is-clicked/is-not-opened/is-not-clicked operators, or when segmentId is set.'),
        operator: z.enum(CONDITION_OPERATORS).optional().describe('Filter-audience / branch condition. Most operators (equals, contains, greater-than, has-tag, etc.) compare the contact\'s "property" field against "value". is-opened/is-clicked/is-not-opened/is-not-clicked are different and do NOT use property: they check whether the contact opened/clicked one specific email sent earlier in THIS SAME automation run - set "value" to that email\'s emailId (from an earlier send-email/notify node\'s emailId field - see get_automation), not a segment or a contact field. is-clicked/is-not-clicked can be narrowed further to one link via "link". This whole operator/property/value/link group is ignored if segmentId is set instead (segment membership is checked there, which is timeframe-based engagement like "opened in the last N days", not tied to one specific email).'),
        value: z.any().optional().describe('Filter-audience / set-value / branch condition. For is-opened/is-clicked/is-not-opened/is-not-clicked: the target email\'s emailId (from an earlier send-email/notify node in this automation) - the API rejects this if it does not match a send-email/notify node\'s emailId in this automation, so get it from a fresh get_automation rather than a stale/remembered id. For has-tag/does-not-have-tag: the tag name. Otherwise: the value to compare against "property".'),
        link: z.string().optional().describe('Filter-audience / branch condition, is-clicked/is-not-clicked only - narrows the check to one specific link URL within the target email (from "value") instead of any link in it.'),
        segmentId: z.string().optional().describe('Filter-audience / branch condition - filters/branches on segment membership instead of operator/property/value/link, which are ignored when this is set. Use this for general engagement windows (e.g. "opened anything in the last 7 days") or audience segments, not for "opened this specific email" - use operator is-opened with value set to the email\'s id for that.'),
        segmentName: z.string().optional().describe('Same as segmentId, by segment name.'),
        excludeUnengaged: z.boolean().optional().describe('Filter-audience / notify / branch condition.'),
        condition: z.boolean().optional().describe('Set true when updating a branch\'s own sub-condition (targeted by nodeId) rather than a top-level node - uses property/operator/value/segmentId/excludeUnengaged above.'),
        addValue: z.array(z.string()).optional().describe('Manage-tags.'),
        removeValue: z.array(z.string()).optional().describe('Manage-tags.'),
        subscriberListId: z.string().optional().describe('Notify - required for this node to activate/merge successfully, even if only using "emails" for extra recipients (optional at add/update time, but the automation will fail validation without it once you try to go live).'),
        subscriberListName: z.string().optional().describe('Same as subscriberListId, by list name.'),
        emails: z.array(z.string()).optional().describe('Notify - extra recipient addresses beyond the contact.'),
        url: z.string().optional().describe('Webhook.'),
        method: z.enum(['POST', 'GET', 'PUT', 'PATCH']).optional().describe('Webhook.'),
        headers: z.record(z.string()).optional().describe('Webhook.'),
        includeContactData: z.boolean().optional().describe('Webhook.'),
        subject: z.string().optional().describe('Send-email/notify - see this tool\'s description for when this applies instead of update_automation_email.'),
        previewText: z.string().optional().describe('Send-email/notify - inbox preview text.'),
        bodyType: z.enum(['html', 'text']).optional().describe('Send-email/notify. Omit to keep using the visual (Chamaileon) editor.'),
        body: z.string().optional().describe(`update only, send-email/notify - HTML/text content (a Handlebars template string, supports {{unsubscribeLink}} and feed loops), only when bodyType is set. To upload a visual (Chamaileon) editor JSON, use update_automation_email. ${CONTACT_MERGE_TAGS}`),
        senderIdentityId: z.string().optional().describe('Send-email/notify.'),
        replyTo: z.string().optional().describe('Send-email/notify.'),
        trackOpens: z.boolean().optional().describe('Defaults to true. Set false to stop adding the open-tracking pixel to this email (opens are not recorded). Send-email steps only.'),
        trackClicks: z.boolean().optional().describe('Defaults to true. Set false to send links as-is instead of through the click tracker (clicks are not recorded). Send-email steps only.'),
        feeds: FEED_SCHEMA.describe('Send-email/notify - RSS/Atom/JSON feeds pulled into the body at send time.'),
        confirm: z.boolean().optional().describe(CONFIRM_DESCRIPTION)
      },
      handler: async (args) => {
        const automationId = await resolveAutomationId({ resolveIdOrRequired, id: args.automationId, name: args.automationName })

        if (args.action === 'restore') {
          const result = await client.put(`/automations/${automationId}/node/${args.nodeId}`, { pendingDeletion: false, emailDeleted: false })
          return textResult(`Restored the step (undid the pending deletion):\n\n${await describeAutomation(client, result)}`)
        }

        if (args.action === 'delete') {
          const { result: deletePreview } = await previewUnlessConfirmed({ client, resolveIdOrRequired, id: automationId, confirm: args.confirm, verb: 'deleting this step from the automation\'s sequence (if the automation is live/paused, this only stages the removal until merged)' })
          if (deletePreview) {
            return deletePreview
          }
          const result = await client.del(`/automations/${automationId}/node/${args.nodeId}`)
          const staged = result.status !== 'draft' && result.draftSequence
          return textResult(`${staged ? 'Flagged the step for deletion (staged in the draft - not applied until merge_automation_draft)' : 'Deleted the step'}:\n\n${await describeAutomation(client, result)}`)
        }

        if (args.action === 'add' && args.nodeType === 'condition' && !args.prevNodeId) {
          return textResult('nodeType "condition" adds an arm to an EXISTING branch node, so prevNodeId is required - set it to that branch node\'s own id (from get_automation).')
        }

        if (args.action === 'add' && args.nodeType === 'branch' && [args.property, args.operator, args.value, args.segmentId, args.segmentName, args.link, args.excludeUnengaged].some(v => v !== undefined)) {
          return textResult('property/operator/value/segmentId/link/excludeUnengaged have no effect when adding a branch - a fresh branch always starts with two default arms ("any") with no id to target yet. Add the branch with just nodeType "branch" (plus prevNodeId if needed), then configure each arm with a follow-up update_automation_step (condition: true, targeting one of the two returned arm ids) or add a third arm with nodeType "condition".')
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
        // update_automation_email names them (document not body, senderIdentity not senderIdentityId,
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
          return textResult(`Added the step:\n\n${await describeAutomation(client, result)}`)
        }

        const result = await client.put(`/automations/${automationId}/node/${args.nodeId}`, body)
        return textResult(`Updated the step:\n\n${await describeAutomation(client, result)}`)
      }
    }, [
      {
        name: 'add_automation_step',
        title: 'Add an automation step',
        description: 'Adds a step to an automation\'s sequence (steps run top to bottom). Use get_automation first to see the sequence and every step\'s id. A new send-email/notify step gets its content with update_automation_email once it has an emailId - on an active/paused automation it has none until the draft is merged, so set its first content with update_automation_step instead. While the automation is a draft this applies immediately; once it is active or paused it is staged as a draft change until merge_automation_draft. Requires confirm: true.',
        fixed: { action: 'add' },
        required: ['nodeType'],
        params: { ...automation, prevNodeId: true, ...pick('nodeType', 'duration', 'durationType', 'waitUntilTime', 'waitUntilDay', 'property', 'operator', 'value', 'link', 'segmentId', 'segmentName', 'excludeUnengaged', 'addValue', 'removeValue', 'subscriberListId', 'subscriberListName', 'emails', 'url', 'method', 'headers', 'includeContactData'), confirm: true }
      },
      {
        name: 'update_automation_step',
        title: 'Update an automation step',
        description: 'Changes a step (or a branch\'s sub-condition, by its own id) in an automation\'s sequence. Use get_automation first to see every step\'s id. send-email/notify content is normally changed with update_automation_email - EXCEPT for a send-email/notify step just added to an active/paused automation: it has no emailId until the draft is merged, so set its content here with nodeType "send-email"/"notify" and the subject/previewText/bodyType/body/senderIdentityId/replyTo/feeds fields. While the automation is a draft this applies immediately; once it is active or paused it is staged as a draft change until merge_automation_draft. Requires confirm: true.',
        fixed: { action: 'update' },
        required: ['nodeId'],
        params: { ...automation, nodeId: true, ...pick('nodeType', 'duration', 'durationType', 'waitUntilTime', 'waitUntilDay', 'property', 'operator', 'value', 'link', 'segmentId', 'segmentName', 'excludeUnengaged', 'addValue', 'removeValue', 'subscriberListId', 'subscriberListName', 'emails', 'url', 'method', 'headers', 'includeContactData'), ...pick('condition', 'subject', 'previewText', 'bodyType', 'body', 'senderIdentityId', 'replyTo', 'trackOpens', 'trackClicks', 'feeds', 'confirm') }
      },
      {
        name: 'delete_automation_step',
        title: 'Delete an automation step',
        description: 'Deletes a step (or a branch arm) from an automation\'s sequence. On an active/paused automation this only stages the removal (shown as "[PENDING DELETION]" in get_automation) until the draft is merged - restore_automation_step undoes that before merging. Requires confirm: true.',
        fixed: { action: 'delete' },
        required: ['nodeId'],
        params: { ...automation, nodeId: true, confirm: true }
      },
      {
        name: 'restore_automation_step',
        title: 'Restore a deleted automation step',
        description: 'Undoes a staged step deletion on an active/paused automation, before the draft is merged.',
        fixed: { action: 'restore' },
        required: ['nodeId'],
        params: { ...automation, nodeId: true }
      }
    ]),
    ...splitTool({
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
        emailId: z.string().optional().describe('From the send-email/notify node\'s emailId field (or from "list").'),
        subject: z.string().optional(),
        previewText: z.string().optional().describe('Inbox preview text, meaningfully affects open rates.'),
        bodyType: z.enum(['html', 'text']).optional(),
        body: z.string().optional().describe(`update only - HTML/text content (a Handlebars template string, supports {{unsubscribeLink}} and feed loops). For the visual (Chamaileon) editor, use chamaileonJsonPath/chamaileonJson instead. ${CONTACT_MERGE_TAGS}`),
        ...chamaileonInputSchema,
        ...chamaileonOutputSchema,
        senderIdentityId: z.string().optional(),
        replyTo: z.string().optional(),
        trackOpens: z.boolean().optional().describe('Defaults to true. Set false to stop adding the open-tracking pixel to this email (opens are not recorded).'),
        trackClicks: z.boolean().optional().describe('Defaults to true. Set false to send links as-is instead of through the click tracker (clicks are not recorded).'),
        feeds: FEED_SCHEMA.describe('Replaces the full feeds list. RSS/Atom/JSON feeds pulled into this email\'s body at send time (see the "body" field for how to reference a feed\'s variableName from the template). In a visual (Chamaileon) document, use it as a loop element\'s expression, e.g. news.item limit=5.'),
        confirm: z.boolean().optional().describe(CONFIRM_DESCRIPTION)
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
          return textResult('emailId is required - use list_automation_emails to see this automation\'s emails.')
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
          return textResult(`Staged the email content change (not live until merged):\n\n${await describeAutomation(client, result)}${unsubscribeWarning}`)
        }
        return textResult(`Updated email content:\n"${result.subject}" (id ${result._id})${unsubscribeWarning}`)
      }
    }, [
      {
        name: 'list_automation_emails',
        title: 'List an automation\'s emails',
        description: 'Lists every email in an automation (one per send-email/notify step) with its emailId and the step that sends it. For how they perform, use get_automation_stats.',
        fixed: { action: 'list' },
        params: automation
      },
      {
        name: 'get_automation_email',
        title: 'Get an automation email',
        description: 'Shows the content of one send-email/notify step\'s email (subject, preview text, body, tracking, feeds) by its emailId.',
        fixed: { action: 'get' },
        required: ['emailId'],
        params: { ...automation, emailId: true, includeChamaileonJson: true, chamaileonJsonOutputPath: true }
      },
      {
        name: 'update_automation_email',
        title: 'Update an automation email',
        description: 'Changes the content of one send-email/notify step\'s email (subject, preview text, body, sender, tracking, feeds) by its emailId. While the automation is a draft this applies immediately; once it is active or paused it is staged as a draft change until merge_automation_draft. Requires confirm: true.',
        fixed: { action: 'update' },
        required: ['emailId'],
        params: { ...automation, emailId: true, ...pick('subject', 'previewText', 'bodyType', 'body', 'chamaileonJsonPath', 'chamaileonJson', 'senderIdentityId', 'replyTo', 'trackOpens', 'trackClicks', 'feeds', 'confirm') }
      }
    ]),
    ...splitTool({
      inputSchema: {
        emails: z.array(z.string()).max(1000).optional().describe('Contact email addresses to remove from the automation, matched exactly. At most 1000 per call.'),
        confirm: z.boolean().optional().describe('Set to true only after telling the user which contacts will be removed from which automation and getting their explicit go-ahead. Omit to get a preview without changing anything.'),
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
        nodeId: z.string().optional().describe('A step\'s own id (from get_automation), or the literal "trigger" for contacts already enrolled but not yet at any step.'),
        limit: z.number().optional().describe('Max contacts to return, capped at 30. Defaults to 10.'),
        skip: z.number().optional().describe('For pagination, once you know there are more than fit in one page.')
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
          return textResult(`Currently running/waiting, by step (use list_automation_step_contacts with a nodeId to see who they are):\n${lines.join('\n')}`)
        }

        if (args.action === 'exclude') {
          if (!args.emails?.length) {
            return textResult('emails is required - the contact email addresses to remove from this automation.')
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
          return textResult('nodeId is required - a step\'s own id from get_automation, or "trigger" for contacts not yet at any step.')
        }
        const result = await client.get(`/automations/${automationId}/running-nodes/${args.nodeId}`, { limit: args.limit, skip: args.skip })
        if (result.count === 0) {
          return textResult('No contacts are currently at this step.')
        }
        const lines = result.items.map(item => `${item.contactId?.email || item.contactId?._id || item.contactId} (${formatRunningStatus(item)})`).join('\n')
        return textResult(`${result.count} contact(s) at this step:\n${lines}${result.count > result.items.length ? '\n(more not shown - pass skip to page through the rest)' : ''}`)
      }
    }, [
      {
        name: 'get_automation_step_counts',
        title: 'Count contacts at each automation step',
        description: 'Shows how many contacts are currently at each step of an automation, named by position and what the step does (running, or waiting at a delay step - completed/errored runs are never counted).',
        fixed: { action: 'counts' },
        params: automation
      },
      {
        name: 'list_automation_step_contacts',
        title: 'List contacts at an automation step',
        description: 'Lists the contacts currently at one step of an automation, with when each waiting contact continues (UTC).',
        fixed: { action: 'list' },
        required: ['nodeId'],
        params: { ...automation, nodeId: true, limit: true, skip: true }
      },
      {
        name: 'exclude_automation_contacts',
        title: 'Remove contacts from an automation',
        description: 'Removes contacts from an automation: their running or waiting runs are stopped and get no further steps (they can still enter again later if the trigger fires again). Cannot be undone. Requires confirm: true.',
        fixed: { action: 'exclude' },
        required: ['emails'],
        params: { ...automation, emails: true, confirm: true }
      }
    ]),
    ...splitTool({
      inputSchema: {
        automationId: z.string().optional(),
        automationName: z.string().optional().describe('Looked up automatically. Provide this if you do not already have the id.'),
        emailId: z.string().optional().describe('From the send-email/notify node\'s emailId, or from get_automation_stats.'),
        from: z.string().optional().describe('Overview/email - only count email events on or after this date (ISO 8601). Contact counts and the SES validation count are always all-time. Range max 366 days.'),
        to: z.string().optional().describe('Overview/email - only count email events on or before this date (ISO 8601).'),
        ...timelineInputSchema,
        email: z.string().optional().describe('Recipients - filter to a single recipient email address.'),
        status: z.enum(['scheduled', 'being-sent', 'sent', 'failed']).optional().describe('Recipients.'),
        opened: z.boolean().optional().describe('Recipients - did/did not open this email.'),
        clicked: z.boolean().optional().describe('Recipients - did/did not click a link in this email.'),
        bounced: z.boolean().optional().describe('Recipients.'),
        validationFailed: z.boolean().optional().describe('Recipients - SES Auto Validation skipped the send as likely undeliverable.'),
        unsubscribed: z.boolean().optional().describe('Recipients - unsubscribed via this email\'s link.'),
        limit: z.number().optional().describe('Recipients - max per page. Defaults to 10, capped at 30.'),
        skip: z.number().optional().describe('Recipients - for pagination.')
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
          const { contacts, totals } = stats
          const emails = await Promise.all(stats.emails.map(async email => ({ ...email, validation: await countSkippedByValidation(client, `/automations/${automationId}/email/${email.emailId}/recipients`) })))
          totals.validation = emails.reduce((sum, email) => sum + email.validation, 0)
          const lines = [
            `"${automation.name}" (id ${automation._id}) - status: ${automation.status}`,
            `Contacts: ${contacts.total} total - ${contacts.active} active (running or waiting), ${contacts.completed} completed (including contacts removed with exclude_automation_contacts), ${contacts.error} errored`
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
          return textResult('emailId is required - use get_automation_stats to see this automation\'s emails.')
        }

        if (args.action === 'email') {
          if (args.interval || args.metric) {
            const timeline = await client.get(`/automations/${automationId}/email/${args.emailId}/stats`, buildStatsQuery(args))
            return textResult(`emailId ${args.emailId} - ${formatTimeline(timeline)}`)
          }
          const [stats, validation] = await Promise.all([
            client.get(`/automations/${automationId}/email/${args.emailId}/stats`, range),
            countSkippedByValidation(client, `/automations/${automationId}/email/${args.emailId}/recipients`)
          ])
          return textResult(`Stats for emailId ${args.emailId}: ${formatEmailStats({ ...stats, validation })}`)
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
          const flags = ['bounced', 'complained', 'unsubscribed', 'paused', 'subscribed', 'resubscribed'].filter(f => r[f]).join(', ')
          return `${r.email} - ${r.status}${r.sentAt ? ` at ${r.sentAt}` : ''}, ${r.opens || 0} opens, ${r.clicks || 0} clicks${flags ? ` (${flags})` : ''}`
        })
        const shownSoFar = (args.skip || 0) + result.items.length
        const more = shownSoFar < result.count ? ` (${result.count - shownSoFar} more - pass skip=${shownSoFar} for the next page)` : ''
        return textResult(`${result.count} recipient(s) total, showing ${result.items.length}${more}:\n${lines.join('\n')}`)
      }
    }, [
      {
        name: 'get_automation_stats',
        title: 'Get automation stats',
        description: 'How many contacts have gone through the automation (active/completed/errored) plus sends/opens/clicks/bounces/complaints for each of its emails and in total. For which step contacts are at right now, use get_automation_step_counts/list_automation_step_contacts.',
        fixed: { action: 'overview' },
        params: { ...automation, from: true, to: true }
      },
      {
        name: 'get_automation_email_stats',
        title: 'Get automation email stats',
        description: 'Sends/opens/clicks/bounces/complaints for one email of an automation, or with interval + metric an hourly/daily/weekly/monthly breakdown (the same data as the app\'s stats chart).',
        fixed: { action: 'email' },
        required: ['emailId'],
        params: { ...automation, emailId: true, from: true, to: true, ...pick(...Object.keys(timelineInputSchema)) }
      },
      {
        name: 'get_automation_email_recipients',
        title: 'Get automation email recipients',
        description: 'Who received one email of an automation and whether they opened/clicked/bounced/unsubscribed. Paginated - use skip to page through more.',
        fixed: { action: 'recipients' },
        required: ['emailId'],
        params: { ...automation, ...pick('emailId', 'email', 'status', 'opened', 'clicked', 'bounced', 'validationFailed', 'unsubscribed', 'limit', 'skip') }
      }
    ]),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'activate_automation',
      title: 'Activate automation',
      pastTense: 'Activated automation',
      verb: 'activating this automation (it will go live and start triggering for matching contacts)',
      description: 'Makes a draft automation live, or re-validates and re-activates one that was paused. Validates the trigger and full sequence first - if anything is invalid, nothing changes and the specific problems are reported instead. Requires confirm: true (see its description).',
      path: '/activate'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'merge_automation_draft',
      title: 'Merge automation draft changes',
      pastTense: 'Merged the staged draft into the live automation',
      verb: 'merging staged draft changes into this live automation (every contact currently mid-automation is moved onto the new sequence from their current position)',
      description: 'Only meaningful when the automation is active/paused and has staged draft changes (trigger/exit-criteria/node edits made after it went live) - see the "Draft changes staged" section in get_automation\'s output. Validates the same way as activate_automation. Requires confirm: true.',
      path: '/merge-draft'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'discard_automation_draft',
      title: 'Discard automation draft changes',
      pastTense: 'Discarded the staged draft',
      verb: 'discarding the staged draft changes below (the live, running automation is not affected, but the staged edits are permanently lost)',
      description: 'Drops any staged trigger/exit-criteria/node edits without touching what is actually live. Requires confirm: true.',
      path: '/discard-draft'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'pause_automation',
      title: 'Pause automation',
      pastTense: 'Paused automation',
      verb: 'pausing this automation (it stops processing steps for contacts already in it, and stops accepting new ones, until resumed)',
      description: 'Requires confirm: true.',
      path: '/pause'
    }),
    lifecycleTool({ client, resolveIdOrRequired }, {
      name: 'resume_automation',
      title: 'Resume automation',
      pastTense: 'Resumed automation',
      verb: 'resuming this paused automation',
      description: 'Re-validates the same way as activate_automation, since the automation\'s configuration may have changed while paused. Requires confirm: true.',
      path: '/resume'
    })
  ]
}
