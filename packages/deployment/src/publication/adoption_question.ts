/** Returns the question asking whether `deployment` may own `tables`. */
export function adoptionQuestion(deployment: string, tables: readonly string[]): string {
  return `Make the deployment "${deployment}" the owner of ${tables.length === 1 ? tables[0] : `${tables.length} tables (${tables.join(', ')})`}?`;
}
