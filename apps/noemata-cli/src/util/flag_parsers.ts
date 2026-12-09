/**
 * Parse a flag that must be a positive number, naming the flag when it isn't.
 * Pass `{ integer: true }` when only whole numbers are meaningful (a worker
 * count, an item limit); the error message then says "positive integer".
 */
export function parsePositive(
  input: string | undefined,
  flag: string,
  options: { integer?: boolean } = {},
): number | undefined {
  if (input === undefined) {
    return undefined;
  }
  const parsed = Number(input);
  const valid = options.integer
    ? Number.isInteger(parsed) && parsed >= 1
    : Number.isFinite(parsed) && parsed > 0;
  if (!valid) {
    const kind = options.integer ? 'positive integer' : 'positive number';
    throw new Error(`${flag} must be a ${kind}, got: ${input}`);
  }
  return parsed;
}
