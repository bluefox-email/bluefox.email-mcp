import { z } from 'zod'
import { textResult } from '../helpers/errors.js'
import { chamaileonInputSchema, chamaileonOutputSchema, readChamaileonDocument, writeChamaileonDocument } from '../helpers/chamaileonDocument.js'
import { splitTool } from './splitTool.js'

function formatTemplateDetail (template) {
  return `"${template.name}" (id ${template._id}) - subject: "${template.subject}"${template.previewText ? `, preview: "${template.previewText}"` : ''}. Tags: ${(template.tags || []).join(', ') || 'none'}. On new project creation: ${template.onProjectCreation || 'do-nothing'}.`
}

export function createTemplateTools ({ client, resolveIdOrRequired }) {
  const template = { templateId: true, templateName: true }
  return [
    ...splitTool({
      inputSchema: {
        templateId: z.string().optional(),
        templateName: z.string().optional().describe('The template, by name - looked up automatically. Provide this if you do not already have the id.'),
        sourceTemplateId: z.string().optional().describe('create only, required unless a Chamaileon JSON is given - the existing template whose visual content gets copied as-is into the new one. Alternatively give sourceTemplateName.'),
        sourceTemplateName: z.string().optional().describe('create only. Looked up automatically.'),
        name: z.string().optional().describe('create only, required - the new template\'s name.'),
        newName: z.string().optional(),
        subject: z.string().optional().describe('create/update. On create, defaults to the source template\'s subject if omitted.'),
        previewText: z.string().optional().describe('create/update. On create, defaults to the source template\'s previewText if omitted. On update, pass an empty string to clear it.'),
        tags: z.array(z.string()).optional().describe('create/update - replaces the whole tag list. On create, defaults to the source template\'s tags if omitted.'),
        onProjectCreation: z.enum(['do-nothing', 'set-as-transactional', 'set-as-triggered', 'set-as-campaign']).optional().describe('Whether new projects automatically get this template set as their default transactional/triggered/campaign email.'),
        ...chamaileonInputSchema,
        ...chamaileonOutputSchema
      },
      handler: async (args) => {
        if (args.action === 'list') {
          const list = await client.get('/templates', { limit: 30 })
          if (list.count === 0) {
            return textResult('No templates exist yet.')
          }
          const names = list.items.map(template => template.name).join(', ')
          return textResult(`${list.count} template(s): ${names}${list.count > list.items.length ? ' (more not shown)' : ''}.`)
        }

        if (args.action === 'create') {
          const document = await readChamaileonDocument(args)
          let source = {}
          if (!document) {
            const sourceId = await resolveIdOrRequired({
              id: args.sourceTemplateId,
              name: args.sourceTemplateName,
              resourcePath: '/templates',
              filterField: 'name',
              label: 'source template'
            })
            source = await client.get(`/templates/${sourceId}`)
          }
          const body = {
            name: args.name,
            subject: args.subject ?? source.subject,
            document: document || source.document,
            tags: args.tags || source.tags,
            previewText: args.previewText ?? source.previewText,
            onProjectCreation: args.onProjectCreation || source.onProjectCreation
          }
          const result = await client.post('/templates', body)
          return textResult(`Created template${document ? ' (from the uploaded Chamaileon JSON)' : ` (from a copy of "${source.name}")`}:\n${formatTemplateDetail(result)}`)
        }

        const id = await resolveIdOrRequired({
          id: args.templateId,
          name: args.templateName,
          resourcePath: '/templates',
          filterField: 'name',
          label: 'template'
        })

        if (args.action === 'get') {
          const template = await client.get(`/templates/${id}`)
          return textResult(formatTemplateDetail(template) + await writeChamaileonDocument(template.document, args))
        }

        if (args.action === 'update') {
          const body = {}
          if (args.newName) {
            body.name = args.newName
          }
          if (args.subject) {
            body.subject = args.subject
          }
          if (args.previewText) {
            body.previewText = args.previewText
          }
          if (args.tags) {
            body.tags = args.tags
          }
          if (args.onProjectCreation) {
            body.onProjectCreation = args.onProjectCreation
          }
          const document = await readChamaileonDocument(args)
          if (document) {
            body.document = document
          }
          const result = await client.patch(`/templates/${id}`, body)
          return textResult(`Updated template:\n${formatTemplateDetail(result)}`)
        }

        await client.del(`/templates/${id}`)
        return textResult('Deleted the template.')
      }
    }, [
      {
        name: 'list_templates',
        title: 'List templates',
        description: 'Lists the templates from bluefox.email\'s visual (Chamaileon) editor by name.',
        fixed: { action: 'list' }
      },
      {
        name: 'get_template',
        title: 'Get template',
        description: 'Shows one template (name, subject, preview text, tags, project creation setting), and with includeChamaileonJson its visual (Chamaileon) editor document.',
        fixed: { action: 'get' },
        params: { ...template, includeChamaileonJson: true, chamaileonJsonOutputPath: true }
      },
      {
        name: 'create_template',
        title: 'Create template',
        description: 'Creates a template for bluefox.email\'s visual (Chamaileon) editor, either by duplicating an existing template\'s visual content under new details, or by uploading a Chamaileon JSON (chamaileonJsonPath/chamaileonJson, subject then required). It cannot create a campaign/transactional/triggered email FROM a template - to put the same visual content on an email, pass the Chamaileon JSON to that email\'s create/update tool instead.',
        fixed: { action: 'create' },
        required: ['name'],
        params: {
          name: 'Required - the new template\'s name.',
          sourceTemplateId: 'Required unless a Chamaileon JSON is given - the existing template whose visual content gets copied as-is into the new one. Alternatively give sourceTemplateName.',
          sourceTemplateName: 'Same as sourceTemplateId, by name. Looked up automatically.',
          subject: 'Defaults to the source template\'s subject if omitted.',
          previewText: 'Defaults to the source template\'s previewText if omitted.',
          tags: 'Defaults to the source template\'s tags if omitted.',
          onProjectCreation: true,
          chamaileonJsonPath: true,
          chamaileonJson: true
        }
      },
      {
        name: 'update_template',
        title: 'Update template',
        description: 'Changes a template\'s name, subject, preview text, tags or project creation setting, and can replace its visual content with an uploaded Chamaileon JSON (chamaileonJsonPath/chamaileonJson).',
        fixed: { action: 'update' },
        params: {
          ...template,
          newName: true,
          subject: true,
          previewText: 'Pass an empty string to clear it.',
          tags: 'Replaces the whole tag list.',
          onProjectCreation: true,
          chamaileonJsonPath: true,
          chamaileonJson: true
        }
      },
      {
        name: 'delete_template',
        title: 'Delete template',
        description: 'Deletes a template.',
        fixed: { action: 'delete' },
        params: template
      }
    ])
  ]
}
