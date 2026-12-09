/**
 * Maximum URL-encoded bytes for each array parameter in a statement.
 * `@clickhouse/client` sends query parameters in the URL. ClickHouse rejects
 * a parameter above the default `http_max_field_value_size` of 131,072 encoded
 * bytes with `Field value too long`. Ten array parameters at this size also
 * fit below `http_max_uri_size` (1 MiB).
 */
export const QUERY_PARAMETER_BATCH_BYTES = 96 * 1024;

/** Maximum number of statements a batched read runs at once. */
export const QUERY_PARAMETER_BATCH_CONCURRENCY = 4;

/** URL-encoded overhead for a string element's quotes and comma separator. */
const STRING_ELEMENT_OVERHEAD = 9;
/** URL-encoded overhead for nested array brackets and comma separator. */
const ARRAY_ELEMENT_OVERHEAD = 9;

/** One element of an `Array(String)` or `Array(Array(String))` parameter. */
type QueryParameterElement = string | readonly string[];

/** Items in one batch and the array parameters built from those items. */
export interface QueryParameterBatch<T, Elements extends Record<string, QueryParameterElement>> {
  items: T[];
  parameters: { [Name in keyof Elements]: Array<Elements[Name]> };
}

/**
 * Returns an upper bound on the URL-encoded size added by one array element.
 * Nested array elements include their brackets and separators.
 */
function elementBytes(value: QueryParameterElement): number {
  if (typeof value !== 'string') {
    return value.reduce((bytes, element) => bytes + elementBytes(element), ARRAY_ELEMENT_OVERHEAD);
  }
  // The client backslash-escapes these characters before it encodes the value.
  const escaped = value.replace(/[\t\n\r'\\]/g, '\\$&');
  return STRING_ELEMENT_OVERHEAD + new URLSearchParams({ '': escaped }).toString().length - 1;
}

/**
 * Splits `items` into consecutive batches. `elementsOf` returns the elements
 * each item adds to named array parameters. Each parameter stays within
 * {@link QUERY_PARAMETER_BATCH_BYTES}, except when one item's element alone
 * exceeds the limit; that item forms its own batch.
 */
export function batchQueryParameters<T, Elements extends Record<string, QueryParameterElement>>(
  items: readonly T[],
  elementsOf: (item: T) => Elements,
): Array<QueryParameterBatch<T, Elements>> {
  type Batch = QueryParameterBatch<T, Elements>;
  const batches: Batch[] = [];
  let batch: Batch | null = null;
  let totals = new Map<string, number>();
  for (const item of items) {
    const elements = Object.entries(elementsOf(item));
    const sizes = elements.map(([, element]) => elementBytes(element));
    const fits = elements.every(
      ([name], index) => (totals.get(name) ?? 0) + sizes[index]! <= QUERY_PARAMETER_BATCH_BYTES,
    );
    if (batch === null || !fits) {
      batch = { items: [], parameters: {} as Batch['parameters'] };
      batches.push(batch);
      totals = new Map();
    }
    batch.items.push(item);
    elements.forEach(([name, element], index) => {
      ((batch!.parameters as Record<string, QueryParameterElement[]>)[name] ??= []).push(element);
      totals.set(name, (totals.get(name) ?? 0) + sizes[index]!);
    });
  }
  return batches;
}
