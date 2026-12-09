/** Maps CLI tokens to keys in the command's options object. */
export interface CommandCLIArguments<K extends string = string> {
  /** Option keys in positional order. Required values are enforced by the option schema. */
  positionals?: readonly K[];
  /**
   * The string-array option key that receives every positional after
   * {@link positionals}. Without it, a positional beyond the declared ones is
   * an error.
   */
  rest?: K;
  /** Flag spellings mapped to string option keys; accept a following value or an equals assignment. */
  valueFlags?: Readonly<Record<`-${string}`, K>>;
  /** Flag spellings mapped to number option keys; values must be finite numbers. */
  numberFlags?: Readonly<Record<`-${string}`, K>>;
  /**
   * Flag spellings mapped to number option keys. Values may be Unix
   * milliseconds, ISO 8601 dates or datetimes, or date math such as `now-1h`.
   * The parser resolves dates and date math to Unix milliseconds.
   */
  dateFlags?: Readonly<Record<`-${string}`, K>>;
  /** Flag spellings mapped to string option keys; values must be durations such as `30s` or `24h`. */
  durationFlags?: Readonly<Record<`-${string}`, K>>;
  /** Flag spellings mapped to string-array option keys; each occurrence appends one value. */
  listFlags?: Readonly<Record<`-${string}`, K>>;
  /**
   * Flag spellings mapped to string-record option keys; each occurrence takes
   * a `key=value` token and sets that entry.
   */
  pairFlags?: Readonly<Record<`-${string}`, K>>;
  /** Flag spellings mapped to option keys whose value is the JSON text that follows the flag. */
  jsonFlags?: Readonly<Record<`-${string}`, K>>;
  /** Flag spellings (including dashes) mapped to boolean option keys; each sets its option to true. */
  booleanFlags?: Readonly<Record<`-${string}`, K>>;
  /** Flag spellings (including dashes) mapped to boolean option keys; each sets its option to false. */
  negatedFlags?: Readonly<Record<`-${string}`, K>>;
}
