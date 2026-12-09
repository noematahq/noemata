const IDENTIFIER_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function toSafeIdentifier(name: string, kind: 'database' | 'table' | 'column'): string {
  if (!IDENTIFIER_REGEX.test(name)) {
    throw new Error(`Invalid ClickHouse ${kind} identifier: ${name}`);
  }
  return name;
}
