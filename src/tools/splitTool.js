export function splitTool (tool, parts) {
  return parts.map(({ name, title, description, fixed, params = {} }) => ({
    name,
    config: {
      title,
      description,
      inputSchema: Object.fromEntries(Object.entries(params).map(([key, value]) => {
        if (typeof value === 'object') {
          return [key, value]
        }
        const schema = tool.inputSchema[key]
        if (!schema) {
          throw new Error(`${name}: unknown param "${key}"`)
        }
        return [key, typeof value === 'string' ? schema.describe(value) : schema]
      }))
    },
    handler: (args, extra) => tool.handler({ ...args, ...fixed }, extra)
  }))
}
