/** Returns a valid frame file with a `$schema` derived from `name`. */
export function frameJSON(name: string): string {
  return JSON.stringify({ $schema: `${name}.schema.json`, view: { tables: {} } });
}
