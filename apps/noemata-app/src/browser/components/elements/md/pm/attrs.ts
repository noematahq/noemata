/** A notebook-block node attribute as a non-empty string, or undefined. */
export function attrString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}
