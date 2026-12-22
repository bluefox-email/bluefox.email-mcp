export function actionHandle (tools, pick) {
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]))
  return {
    handler: (args, extra) => byName[typeof pick === 'function' ? pick(args) : pick[args.action]].handler(args, extra)
  }
}
