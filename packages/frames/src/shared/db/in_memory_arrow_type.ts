import {
  bool,
  field,
  float32,
  float64,
  int,
  list,
  map,
  nullType,
  TimeUnit,
  timestamp,
  utf8,
  type DataType,
  type Field,
} from '@uwdata/flechette';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';

const ARROW_TYPES = new WeakMap<InMemoryValueType, DataType>();
const FIELDS = new WeakMap<object, Field>();

/** A planned column with a fixed output name and value type. */
export interface InMemoryPlannedColumn {
  readonly output: string;
  readonly type: InMemoryValueType;
}

/**
 * Returns the Arrow type for a planned value type, reusing the type for the
 * same value-type object across executions.
 */
export function inMemoryArrowType(type: InMemoryValueType): DataType {
  let arrow = ARROW_TYPES.get(type);
  if (arrow === undefined) {
    arrow = arrowType(type);
    ARROW_TYPES.set(type, arrow);
  }
  return arrow;
}

/**
 * Returns an Arrow field for `name` and `type`, caching it by `column`.
 */
export function inMemoryField(column: object, name: string, type: InMemoryValueType): Field {
  let planned = FIELDS.get(column);
  if (planned === undefined) {
    planned = field(name, inMemoryArrowType(type), type.nullable);
    FIELDS.set(column, planned);
  }
  return planned;
}

/** Returns the cached Arrow field for a planned column's output name and type. */
export function inMemoryColumnField(column: InMemoryPlannedColumn): Field {
  return inMemoryField(column, column.output, column.type);
}

function arrowType(type: InMemoryValueType): DataType {
  const value = type.value;
  if ('integer' in value) {
    return int(value.integer.bits, value.integer.signed);
  }
  if ('float' in value) {
    return value.float.bits === 32 ? float32() : float64();
  }
  if ('string' in value) {
    return utf8();
  }
  if ('boolean' in value) {
    return bool();
  }
  if ('temporal' in value) {
    return timestamp(TimeUnit.MILLISECOND, value.temporal.timezone ?? 'UTC');
  }
  if ('list' in value) {
    const element = value.list.element;
    return list(field('item', inMemoryArrowType(element), element.nullable));
  }
  if ('map' in value) {
    const { key, value: entry } = value.map;
    return map(
      field('key', inMemoryArrowType(key), false),
      field('value', inMemoryArrowType(entry), entry.nullable),
    );
  }
  return nullType();
}
