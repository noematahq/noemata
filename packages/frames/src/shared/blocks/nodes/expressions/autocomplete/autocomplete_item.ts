/**
 * A single autocomplete suggestion returned by the `@expr/autocomplete`
 * expression compiler.
 */
export interface AutocompleteItem {
  /** The raw value (used for programmatic selection). */
  value: string;
  /** Display label (may equal `value`). */
  title: string;
}
