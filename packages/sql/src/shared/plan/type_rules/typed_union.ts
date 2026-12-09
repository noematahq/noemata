import { sameValue, type InMemoryValueType } from '../in_memory_type.ts';

/**
 * The `UNION ALL` column type of arms whose columns have one type apart from
 * nullability: that type, nullable when an arm's column is nullable or reads
 * only NULL. Every dialect gives equal types this result; a widening such as
 * `UInt8` with `Int32` returns `undefined`. A list or a map unifies only with
 * itself, as neither has a nullable form in the dialects that hold one.
 */
export function equalUnionType(types: readonly InMemoryValueType[]): InMemoryValueType | undefined {
  const present = types.filter((type) => !('null' in type.value));
  const first = present[0];
  if (first === undefined) {
    return types[0];
  }
  const nested = 'list' in first.value || 'map' in first.value;
  if (nested && present.length !== types.length) {
    return undefined;
  }
  let nullable = present.length !== types.length;
  for (const type of present) {
    if (!sameValue(type.value, first.value)) {
      return undefined;
    }
    nullable ||= type.nullable;
  }
  return nullable === first.nullable ? first : { value: first.value, nullable };
}
