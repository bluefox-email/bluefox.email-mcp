export async function countSkippedByValidation (client, recipientsPath) {
  const result = await client.get(recipientsPath, { filter: { validationFailed: true }, limit: 1 })
  return result.count
}
