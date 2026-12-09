import { inMemoryExecutionValue } from '@noemata/sql/plan/in_memory_execution_value.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type {
  InMemoryJSONFunction,
  InMemoryOp,
  InMemoryOperands,
} from '@noemata/sql/plan/in_memory_type_rules.ts';
import type {
  InMemoryExecutionValue,
  InMemoryExpression,
  InMemoryLiteral,
  InMemoryTypedExpression,
  NumberTextStyle,
} from '@noemata/sql/plan/query_plan.ts';

/** The `json` operation of each ClickHouse JSON function the in-memory planner reads. */
const CLICKHOUSE_JSON_OPERATIONS: Readonly<Record<string, InMemoryOp>> = {
  JSONExtractString: { json: { function: 'string' } },
  JSONExtractRaw: { json: { function: 'raw' } },
  JSONExtractInt: { json: { function: 'integer' } },
  JSONExtractBool: { json: { function: 'boolean' } },
  JSONHas: { json: { function: 'has' } },
  JSONLength: { json: { function: 'length' } },
  JSONExtractArrayRaw: { json: { function: 'array_raw' } },
  JSONExtract: { json: { function: 'array_string' } },
};

/** The `json` operation of the ClickHouse function `name`, or `undefined` for another function. */
export function clickHouseJSONOperation(name: string): InMemoryOp | undefined {
  return Object.hasOwn(CLICKHOUSE_JSON_OPERATIONS, name)
    ? CLICKHOUSE_JSON_OPERATIONS[name]
    : undefined;
}

/**
 * Types `JSONExtractString`, `JSONExtractRaw`, `JSONExtractInt`,
 * `JSONExtractBool`, `JSONHas`, `JSONLength`, `JSONExtractArrayRaw` and
 * `JSONExtract(…, 'Array(String)')` when the document is a string and each
 * key is a constant or an execution parameter of type `String`. The executor
 * reads the keys' values. ClickHouse reads an integer key as a position, so
 * calls with an integer key stay remote. Calls with a NULL or nullable key,
 * a key computed per row, or another `JSONExtract` type also stay remote.
 *
 * ClickHouse returns a default where the JSON instructions return NULL: `''`
 * from the two text extractions, 0 from `JSONExtractInt` and `JSONLength`,
 * false from `JSONExtractBool`, and an empty array from the two array
 * functions. A NULL document gives NULL from the scalar functions. ClickHouse
 * fails on a nullable document for the array functions, so those calls stay
 * remote.
 */
export function typedClickHouseJSON(
  name: InMemoryJSONFunction,
  operands: InMemoryOperands,
  numbers: NumberTextStyle,
): InMemoryTypedExpression | undefined {
  const source = operands.count === 0 ? undefined : operands.at(0);
  if (source === undefined || !('string' in source.type.value)) {
    return undefined;
  }
  const array = name === 'array_string' || name === 'array_raw';
  // ClickHouse has no `Nullable(Array)` and fails on a nullable operand.
  if (array && source.type.nullable) {
    return undefined;
  }
  let keys = operands.count;
  if (name === 'array_string') {
    // The last argument names the result type; only `Array(String)` has an instruction.
    keys--;
    const type = keys < 1 ? undefined : operands.constant(operands.at(keys));
    if (type?.value !== 'Array(String)') {
      return undefined;
    }
  }
  const path: InMemoryExecutionValue[] = [];
  for (let index = 1; index < keys; index++) {
    // The executor reads the key's value, so a parameter key types once for all values.
    const operand = operands.at(index);
    const key = inMemoryExecutionValue(operand);
    if (
      operand === undefined ||
      key === undefined ||
      !operands.isConstant(operand) ||
      !('string' in operand.type.value) ||
      operand.type.nullable
    ) {
      return undefined;
    }
    path.push(key);
  }
  const document: InMemoryExpression = { json_document: { source: source.expression } };
  const { nullable } = source.type;
  if (array) {
    const type: InMemoryValueType = {
      value: { list: { element: { value: { string: {} }, nullable: false } } },
      nullable: false,
    };
    // `JSONExtract(…, 'Array(String)')` reads each element as `JSONExtractString`
    // does. It returns `''` for JSON `null`; `JSONExtractArrayRaw` keeps JSON text.
    const elements: InMemoryExpression = {
      json_array_text: {
        document,
        path,
        unquote: name === 'array_string',
        numbers,
        null_element: name === 'array_string' ? '' : null,
      },
    };
    return {
      expression: { coalesce: { expressions: [elements, { list: { elements: [], type } }] } },
      type,
    };
  }
  if (name === 'has') {
    return {
      expression: { json_exists: { document, path } },
      type: { value: { boolean: {} }, nullable },
    };
  }
  if (name === 'integer') {
    return withDefault(
      source,
      { json_integer: { document, path, doubles: 'truncate', strings: 'parse' } },
      0n,
      { integer: { bits: 64, signed: true } },
    );
  }
  if (name === 'boolean') {
    // ClickHouse types the result `UInt8`, which a boolean projection becomes.
    return withDefault(source, { json_boolean: { document, path, integers: 'nonzero' } }, false, {
      boolean: {},
    });
  }
  if (name === 'length') {
    return withDefault(source, { json_length: { document, path } }, 0n, {
      integer: { bits: 64, signed: false },
    });
  }
  return withDefault(
    source,
    { json_text: { document, path, unquote: name === 'string', numbers } },
    '',
    { string: {} },
  );
}

/** Returns `value` or `fallback` when `value` is NULL, and NULL when the source operand is NULL. */
function withDefault(
  source: InMemoryTypedExpression,
  value: InMemoryExpression,
  fallback: InMemoryLiteral,
  type: InMemoryValueType['value'],
): InMemoryTypedExpression {
  const defaulted: InMemoryExpression = {
    coalesce: { expressions: [value, { literal: { value: fallback, id: null } }] },
  };
  if (!source.type.nullable) {
    return { expression: defaulted, type: { value: type, nullable: false } };
  }
  return {
    expression: {
      case: {
        operand: null,
        nulls_equal: false,
        branches: [
          {
            when: { not: { expression: { is_null: { expression: source.expression } } } },
            then: defaulted,
          },
        ],
        otherwise: { literal: { value: null, id: null } },
      },
    },
    type: { value: type, nullable: true },
  };
}
