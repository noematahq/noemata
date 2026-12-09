/**
 * The value `value` holds when `isValue` accepts it, given directly or as JSON
 * text. `null` and `undefined` hold no value. Throws the error `invalid`
 * builds for any other value, with the parse error as its cause when the JSON
 * text does not parse.
 */
export function valueFromJSON<T>(
  value: unknown,
  isValue: (parsed: unknown) => parsed is T,
  invalid: (options?: { cause: unknown }) => Error,
): T | null {
  if (value == null) {
    return null;
  }
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch (cause) {
      throw invalid({ cause });
    }
  }
  if (!isValue(parsed)) {
    throw invalid();
  }
  return parsed;
}
