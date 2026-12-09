/**
 * `value`, a typed or bound in-memory plan or a part of one, with each
 * `fragment` instruction replaced by its code's body applied to its
 * arguments: the instruction tree the typer built before fragments, which
 * tests compare plans by.
 */
export function inlinedInMemoryFragments<T>(value: T): T {
  return inlined(value, null) as T;
}

function inlined(value: unknown, operands: readonly unknown[] | null): unknown {
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => inlined(item, operands));
  }
  const record = value as Record<string, unknown>;
  if (operands !== null) {
    const argument = argumentIndex(record);
    if (argument !== undefined) {
      return operands[argument];
    }
  }
  if ('fragment' in record) {
    const fragment = record.fragment as { code: { body: unknown }; arguments: readonly unknown[] };
    const outer = fragment.arguments.map((argument) => inlined(argument, operands));
    return inlined(fragment.code.body, outer);
  }
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    result[key] = inlined(child, operands);
  }
  return result;
}

/** The argument a fragment body's column or parameter read reads, or `undefined` for another node. */
function argumentIndex(record: Record<string, unknown>): number | undefined {
  const keys = Object.keys(record);
  if (keys.length !== 1) {
    return undefined;
  }
  if ('column' in record) {
    return (record.column as { ref: number }).ref;
  }
  if ('parameter' in record) {
    return (record.parameter as { index: number }).index;
  }
  return undefined;
}
