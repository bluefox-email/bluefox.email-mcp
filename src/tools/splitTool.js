export function splitTool (tool, parts) {
  return parts.map(({ name, title, description, fixed, params = {}, required = [] }) => ({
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
        const described = typeof value === 'string' ? schema.describe(value) : schema
        return [key, required.includes(key) ? described.unwrap().describe(described.description) : described]
      }))
    },
    handler: (args, extra) => tool.handler({ ...args, ...fixed }, extra)
  }))
}
