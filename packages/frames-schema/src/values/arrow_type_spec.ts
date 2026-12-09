import type { DataType, Field } from '@uwdata/flechette';
import {
  IntervalUnit,
  TimeUnit,
  binary,
  bool,
  dateDay,
  dateMillisecond,
  decimal128,
  decimal256,
  decimal32,
  decimal64,
  dictionary,
  duration,
  field,
  fixedSizeBinary,
  fixedSizeList,
  float16,
  float32,
  float64,
  int16,
  int32,
  int64,
  int8,
  interval,
  largeBinary,
  largeList,
  largeUtf8,
  list,
  map,
  nullType,
  struct,
  timeMicrosecond,
  timeMillisecond,
  timeNanosecond,
  timeSecond,
  timestamp,
  uint16,
  uint32,
  uint64,
  uint8,
  utf8,
} from '@uwdata/flechette';
import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import { blocksDocument } from '../schema_documents.ts';

const SIMPLE_ARROW_TYPE_NAMES = [
  'null',
  'bool',
  'int8',
  'int16',
  'int32',
  'int64',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'float16',
  'float32',
  'float64',
  'binary',
  'utf8',
  'date_day',
  'date_millisecond',
  'time_second',
  'time_millisecond',
  'time_microsecond',
  'time_nanosecond',
  'large_binary',
  'large_utf8',
] as const;

type SimpleArrowTypeName = (typeof SIMPLE_ARROW_TYPE_NAMES)[number];

interface ArrowFieldDefinition {
  type: ArrowTypeSpec;
  nullable?: boolean;
}

export type ArrowFieldSpec = ArrowTypeSpec | ArrowFieldDefinition;

type ConfiguredSimpleArrowType = {
  [K in SimpleArrowTypeName]: { [P in K]: { nullable?: boolean } };
}[SimpleArrowTypeName];

export type ArrowTypeSpec =
  | SimpleArrowTypeName
  | ConfiguredSimpleArrowType
  | { list: ArrowFieldDefinition }
  | { large_list: ArrowFieldDefinition }
  | { struct: Record<string, ArrowFieldSpec> }
  | {
      map: {
        key: ArrowFieldSpec;
        value: ArrowFieldSpec;
        keys_sorted?: boolean;
      };
    }
  | { fixed_size_binary: { byte_width: number } }
  | { fixed_size_list: ArrowFieldDefinition & { list_size: number } }
  | {
      timestamp: {
        unit: ArrowTimeUnit;
        timezone?: string | null;
      };
    }
  | { duration: { unit: ArrowTimeUnit } }
  | { interval: { unit: ArrowIntervalUnit } }
  | { decimal32: ArrowDecimalSpec }
  | { decimal64: ArrowDecimalSpec }
  | { decimal128: ArrowDecimalSpec }
  | { decimal256: ArrowDecimalSpec }
  | {
      dictionary: {
        type: ArrowTypeSpec;
        index_type?: ArrowIntegerTypeName;
        ordered?: boolean;
        id?: number;
      };
    };

type ArrowIntegerTypeName =
  'int8' | 'int16' | 'int32' | 'int64' | 'uint8' | 'uint16' | 'uint32' | 'uint64';

type ArrowTimeUnit = 'second' | 'millisecond' | 'microsecond' | 'nanosecond';
type ArrowIntervalUnit = 'year_month' | 'day_time' | 'month_day_nano';

interface ArrowDecimalSpec {
  precision: number;
  scale: number;
}

/** Authored Apache Arrow type description used by table factories. */
export const arrowTypeSpecSchema: Definition<ArrowTypeSpec> = blocksDocument.def(
  'ArrowTypeSpec',
  ts.lazy((): Schema =>
    ts.oneOf([
      ts.string([...SIMPLE_ARROW_TYPE_NAMES]),
      ...SIMPLE_ARROW_TYPE_NAMES.map((name) =>
        variant(name, ts.object({ nullable: ts.boolean() }, { additionalProperties: false })),
      ),
      variant('list', arrowFieldDefinitionSchema()),
      variant('large_list', arrowFieldDefinitionSchema()),
      variant(
        'struct',
        ts.object({}, { additionalProperties: arrowFieldSpecSchema(), minProperties: 1 }),
      ),
      variant(
        'map',
        ts.object(
          {
            key: arrowFieldSpecSchema(),
            value: arrowFieldSpecSchema(),
            keys_sorted: ts.boolean(),
          },
          { required: ['key', 'value'], additionalProperties: false },
        ),
      ),
      variant(
        'fixed_size_binary',
        ts.robject({ byte_width: positiveIntegerSchema() }, { additionalProperties: false }),
      ),
      variant(
        'fixed_size_list',
        ts.object(
          {
            type: ts.lazy((): Schema => arrowTypeSpecSchema),
            nullable: ts.boolean(),
            list_size: positiveIntegerSchema(),
          },
          { required: ['type', 'list_size'], additionalProperties: false },
        ),
      ),
      variant(
        'timestamp',
        ts.object(
          {
            unit: timeUnitSchema(),
            timezone: ts.oneOf([ts.string(), ts.null()]),
          },
          { required: ['unit'], additionalProperties: false },
        ),
      ),
      variant('duration', ts.robject({ unit: timeUnitSchema() }, { additionalProperties: false })),
      variant(
        'interval',
        ts.robject(
          { unit: ts.string(['year_month', 'day_time', 'month_day_nano']) },
          { additionalProperties: false },
        ),
      ),
      ...(
        [
          ['decimal32', 9],
          ['decimal64', 18],
          ['decimal128', 38],
          ['decimal256', 76],
        ] as const
      ).map(([name, maximumPrecision]) =>
        variant(
          name,
          ts.robject(
            {
              precision: ts.number({ minimum: 1, maximum: maximumPrecision, multipleOf: 1 }),
              scale: ts.number({ minimum: 0, maximum: maximumPrecision, multipleOf: 1 }),
            },
            { additionalProperties: false },
          ),
        ),
      ),
      variant(
        'dictionary',
        ts.object(
          {
            type: ts.lazy((): Schema => arrowTypeSpecSchema),
            index_type: ts.string([
              'int8',
              'int16',
              'int32',
              'int64',
              'uint8',
              'uint16',
              'uint32',
              'uint64',
            ]),
            ordered: ts.boolean(),
            id: ts.number({ multipleOf: 1 }),
          },
          { required: ['type'], additionalProperties: false },
        ),
      ),
    ]),
  ),
);

function variant(name: string, value: Schema): Schema {
  return ts.robject({ [name]: value }, { additionalProperties: false });
}

function arrowFieldDefinitionSchema(): Schema {
  return ts.object(
    { type: ts.lazy((): Schema => arrowTypeSpecSchema), nullable: ts.boolean() },
    { required: ['type'], additionalProperties: false },
  );
}

function arrowFieldSpecSchema(): Schema {
  return ts.oneOf([ts.lazy((): Schema => arrowTypeSpecSchema), arrowFieldDefinitionSchema()]);
}

function positiveIntegerSchema(): Schema<number> {
  return ts.number({ minimum: 1, multipleOf: 1 });
}

function timeUnitSchema(): Schema<ArrowTimeUnit> {
  return ts.string(['second', 'millisecond', 'microsecond', 'nanosecond']);
}

const SIMPLE_FACTORIES: Record<SimpleArrowTypeName, () => DataType> = {
  null: nullType,
  bool,
  int8,
  int16,
  int32,
  int64,
  uint8,
  uint16,
  uint32,
  uint64,
  float16,
  float32,
  float64,
  binary,
  utf8,
  date_day: dateDay,
  date_millisecond: dateMillisecond,
  time_second: timeSecond,
  time_millisecond: timeMillisecond,
  time_microsecond: timeMicrosecond,
  time_nanosecond: timeNanosecond,
  large_binary: largeBinary,
  large_utf8: largeUtf8,
};

const TIME_UNITS: Record<ArrowTimeUnit, (typeof TimeUnit)[keyof typeof TimeUnit]> = {
  second: TimeUnit.SECOND,
  millisecond: TimeUnit.MILLISECOND,
  microsecond: TimeUnit.MICROSECOND,
  nanosecond: TimeUnit.NANOSECOND,
};

const INTERVAL_UNITS: Record<ArrowIntervalUnit, (typeof IntervalUnit)[keyof typeof IntervalUnit]> =
  {
    year_month: IntervalUnit.YEAR_MONTH,
    day_time: IntervalUnit.DAY_TIME,
    month_day_nano: IntervalUnit.MONTH_DAY_NANO,
  };

/** Convert an authored Arrow type description to Flechette's runtime type. */
export function toArrowDataType(spec: ArrowTypeSpec): DataType {
  if (typeof spec === 'string') {
    return SIMPLE_FACTORIES[spec]();
  }
  const simpleName = Object.keys(spec)[0] as SimpleArrowTypeName;
  if (simpleName in SIMPLE_FACTORIES) {
    return SIMPLE_FACTORIES[simpleName]();
  }
  if ('list' in spec) {
    return list(toArrowField('item', spec.list));
  }
  if ('large_list' in spec) {
    return largeList(toArrowField('item', spec.large_list));
  }
  if ('struct' in spec) {
    return struct(Object.entries(spec.struct).map(([name, child]) => toArrowField(name, child)));
  }
  if ('map' in spec) {
    return map(
      toArrowField('key', spec.map.key),
      toArrowField('value', spec.map.value),
      spec.map.keys_sorted,
    );
  }
  if ('fixed_size_binary' in spec) {
    return fixedSizeBinary(spec.fixed_size_binary.byte_width);
  }
  if ('fixed_size_list' in spec) {
    return fixedSizeList(
      toArrowField('item', spec.fixed_size_list),
      spec.fixed_size_list.list_size,
    );
  }
  if ('timestamp' in spec) {
    return timestamp(TIME_UNITS[spec.timestamp.unit], spec.timestamp.timezone);
  }
  if ('duration' in spec) {
    return duration(TIME_UNITS[spec.duration.unit]);
  }
  if ('interval' in spec) {
    return interval(INTERVAL_UNITS[spec.interval.unit]);
  }
  if ('decimal32' in spec) {
    return decimal32(spec.decimal32.precision, spec.decimal32.scale);
  }
  if ('decimal64' in spec) {
    return decimal64(spec.decimal64.precision, spec.decimal64.scale);
  }
  if ('decimal128' in spec) {
    return decimal128(spec.decimal128.precision, spec.decimal128.scale);
  }
  if ('decimal256' in spec) {
    return decimal256(spec.decimal256.precision, spec.decimal256.scale);
  }
  if ('dictionary' in spec) {
    const indexType = spec.dictionary.index_type
      ? (toArrowDataType(spec.dictionary.index_type) as ReturnType<typeof int8>)
      : undefined;
    return dictionary(
      toArrowDataType(spec.dictionary.type),
      indexType,
      spec.dictionary.ordered,
      spec.dictionary.id,
    );
  }
  throw new TypeError(`Unknown Arrow type "${Object.keys(spec)[0]}"`);
}

/** Convert a field shorthand or definition to a named Flechette field. */
export function toArrowField(name: string, spec: ArrowFieldSpec): Field {
  if (typeof spec === 'object' && 'type' in spec) {
    return field(
      name,
      toArrowDataType(spec.type),
      spec.nullable ?? configuredNullability(spec.type),
    );
  }
  if (typeof spec === 'object') {
    const simpleName = Object.keys(spec)[0] as SimpleArrowTypeName;
    if (simpleName in SIMPLE_FACTORIES) {
      return field(
        name,
        SIMPLE_FACTORIES[simpleName](),
        (spec as Record<string, { nullable?: boolean }>)[simpleName].nullable,
      );
    }
  }
  return field(name, toArrowDataType(spec));
}

function configuredNullability(spec: ArrowTypeSpec): boolean | undefined {
  if (typeof spec !== 'object') {
    return undefined;
  }
  const name = Object.keys(spec)[0] as SimpleArrowTypeName;
  return name in SIMPLE_FACTORIES
    ? (spec as Record<string, { nullable?: boolean }>)[name].nullable
    : undefined;
}
