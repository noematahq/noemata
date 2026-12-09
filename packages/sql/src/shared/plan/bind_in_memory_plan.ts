import { OPERAND_FIELDS } from './in_memory_expression_identity.ts';
import type {
  InMemoryExecutionValue,
  InMemoryExpression,
  InMemoryExternalColumns,
  InMemoryTableOperation,
  InMemoryWindowValue,
} from './query_plan.ts';

/**
 * Writes the position in `columns`, the input's column names in order, of
 * each entry of `source`. Throws when the input lacks a column the source
 * reads.
 */
export function bindExternalColumns(
  source: InMemoryExternalColumns<number>,
  columns: Iterable<string>,
): void {
  const { columns: entries, positions } = source;
  positions.fill(-1);
  let position = 0;
  for (const name of columns) {
    for (let index = 0; index < entries.length; index++) {
      if (entries[index]!.source === name) {
        positions[index] = position;
      }
    }
    position++;
  }
  const missing = positions.indexOf(-1);
  if (missing !== -1) {
    throw new Error(
      `The in-memory input "${source.name}" has no column "${entries[missing]!.source}"`,
    );
  }
}

/** The column names of an operation's output table, in order. */
export function operationOutputNames(
  operation: InMemoryTableOperation,
  input: readonly string[],
): readonly string[] {
  if ('compute' in operation) {
    return [...input, ...operation.compute.columns.map((column) => column.output)];
  }
  if ('window' in operation) {
    return [...input, ...operation.window.columns.map((column) => column.output)];
  }
  if ('array_join' in operation) {
    return [...input, operation.array_join.output];
  }
  if ('changes' in operation) {
    return [...input, ...operation.changes.outputs];
  }
  if ('project' in operation) {
    return operation.project.columns.map(({ output }) => output);
  }
  if ('aggregate' in operation) {
    return [...operation.aggregate.keys, ...operation.aggregate.aggregates].map(
      ({ output }) => output,
    );
  }
  return input;
}

/** Replace every column reference an operation reads from its input table. */
export function bindOperation<From, To>(
  operation: InMemoryTableOperation<From>,
  bindName: (ref: From) => To,
): InMemoryTableOperation<To> {
  const bind = (expression: InMemoryExpression<From>) => bindExpression(expression, bindName);
  if ('filter' in operation) {
    return { filter: { predicate: bind(operation.filter.predicate) } };
  }
  if ('sort' in operation) {
    return {
      sort: {
        ...operation.sort,
        items: operation.sort.items.map((item) => ({ ...item, column: bindName(item.column) })),
      },
    };
  }
  if ('compute' in operation) {
    return {
      compute: {
        columns: operation.compute.columns.map((column) => ({
          ...column,
          expression: bind(column.expression),
        })),
      },
    };
  }
  if ('window' in operation) {
    return {
      window: {
        ...operation.window,
        columns: operation.window.columns.map((column) => ({
          ...column,
          value: bindWindowValue(column.value, bind),
          partition_by: column.partition_by.map(bind),
          order_by: column.order_by.map((item) => ({
            ...item,
            expression: bind(item.expression),
          })),
        })),
      },
    };
  }
  if ('array_join' in operation) {
    return {
      array_join: { ...operation.array_join, expression: bind(operation.array_join.expression) },
    };
  }
  if ('changes' in operation) {
    const { value, along, by, ...options } = operation.changes;
    return {
      changes: { ...options, value: bindName(value), along: bindName(along), by: by.map(bindName) },
    };
  }
  if ('densify' in operation) {
    const { along, by, fill } = operation.densify;
    return { densify: { along: bindName(along), by: by.map(bindName), fill } };
  }
  if ('project' in operation) {
    return {
      project: {
        columns: operation.project.columns.map(({ source, output }) => ({
          source: bindName(source),
          output,
        })),
      },
    };
  }
  if ('aggregate' in operation) {
    return {
      aggregate: {
        argument_evaluation: operation.aggregate.argument_evaluation,
        signed_zeros: operation.aggregate.signed_zeros,
        keys: operation.aggregate.keys.map((key) => ({
          ...key,
          expression: bind(key.expression),
        })),
        aggregates: operation.aggregate.aggregates.map((aggregate) => {
          const { filter, ...kernel } = aggregate;
          const options = filter === undefined ? {} : { filter: bind(filter) };
          if ('first' in kernel) {
            return {
              ...kernel,
              ...options,
              first: { ...kernel.first, expression: bind(kernel.first.expression) },
            };
          }
          if ('min' in kernel) {
            return {
              ...kernel,
              ...options,
              min: { ...kernel.min, expression: bind(kernel.min.expression) },
            };
          }
          if ('count' in kernel) {
            return {
              ...kernel,
              ...options,
              count: {
                expression: kernel.count.expression === null ? null : bind(kernel.count.expression),
              },
            };
          }
          if ('count_distinct' in kernel) {
            return {
              ...kernel,
              ...options,
              count_distinct: { expression: bind(kernel.count_distinct.expression) },
            };
          }
          if ('sum' in kernel) {
            return {
              ...kernel,
              ...options,
              sum: { ...kernel.sum, expression: bind(kernel.sum.expression) },
            };
          }
          return {
            ...kernel,
            ...options,
            max: { ...kernel.max, expression: bind(kernel.max.expression) },
          };
        }),
      },
    };
  }
  return operation;
}

/**
 * Calls `visit` with each column reference an operation reads from its input
 * table, in the order {@link bindOperation} binds them, without building
 * anything.
 */
export function visitOperationReads<C>(
  operation: InMemoryTableOperation<C>,
  visit: (ref: C) => void,
): void {
  if ('filter' in operation) {
    visitColumnReads(operation.filter.predicate, visit);
  } else if ('sort' in operation) {
    for (const item of operation.sort.items) {
      visit(item.column);
    }
  } else if ('compute' in operation) {
    for (const column of operation.compute.columns) {
      visitColumnReads(column.expression, visit);
    }
  } else if ('window' in operation) {
    for (const column of operation.window.columns) {
      const { value } = column;
      if ('sum' in value) {
        visitColumnReads(value.sum.expression, visit);
      } else if ('count' in value && value.count.expression !== null) {
        visitColumnReads(value.count.expression, visit);
      }
      for (const expression of column.partition_by) {
        visitColumnReads(expression, visit);
      }
      for (const item of column.order_by) {
        visitColumnReads(item.expression, visit);
      }
    }
  } else if ('array_join' in operation) {
    visitColumnReads(operation.array_join.expression, visit);
  } else if ('changes' in operation) {
    const { value, along, by } = operation.changes;
    visit(value);
    visit(along);
    for (const ref of by) {
      visit(ref);
    }
  } else if ('densify' in operation) {
    visit(operation.densify.along);
    for (const ref of operation.densify.by) {
      visit(ref);
    }
  } else if ('project' in operation) {
    for (const column of operation.project.columns) {
      visit(column.source);
    }
  } else if ('aggregate' in operation) {
    for (const key of operation.aggregate.keys) {
      visitColumnReads(key.expression, visit);
    }
    for (const aggregate of operation.aggregate.aggregates) {
      if (aggregate.filter !== undefined) {
        visitColumnReads(aggregate.filter, visit);
      }
      const expression =
        'first' in aggregate
          ? aggregate.first.expression
          : 'min' in aggregate
            ? aggregate.min.expression
            : 'count' in aggregate
              ? aggregate.count.expression
              : 'count_distinct' in aggregate
                ? aggregate.count_distinct.expression
                : 'sum' in aggregate
                  ? aggregate.sum.expression
                  : aggregate.max.expression;
      if (expression !== null) {
        visitColumnReads(expression, visit);
      }
    }
  }
}

/**
 * Calls `visit` with each column reference of `expression`, depth first in
 * field order, without building anything. Every field named in
 * {@link OPERAND_FIELDS} is read as an operand.
 */
export function visitColumnReads<C>(
  expression: InMemoryExpression<C>,
  visit: (ref: C) => void,
): void {
  if ('column' in expression) {
    visit(expression.column.ref);
    return;
  }
  if ('literal' in expression || 'parameter' in expression) {
    return;
  }
  if ('fragment' in expression) {
    for (const operand of expression.fragment.arguments) {
      visitColumnReads(operand, visit);
    }
    return;
  }
  for (const kind in expression) {
    visitFieldReads((expression as Record<string, object>)[kind]!, visit);
  }
}

function visitFieldReads<C>(record: object, visit: (ref: C) => void): void {
  for (const name in record) {
    const value = (record as Record<string, unknown>)[name];
    if (typeof value !== 'object' || value === null) {
      continue;
    }
    if (OPERAND_FIELDS.has(name)) {
      if (Array.isArray(value)) {
        for (const operand of value as InMemoryExpression<C>[]) {
          visitColumnReads(operand, visit);
        }
      } else {
        visitColumnReads(value as InMemoryExpression<C>, visit);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'object' && item !== null) {
          visitFieldReads(item, visit);
        }
      }
    } else if (!('nullable' in value)) {
      visitFieldReads(value, visit);
    }
  }
}

/**
 * Replace every column reference while preserving the scalar operation tree;
 * a constant that holds an execution parameter's index becomes a read of it.
 */
export function bindExpression<From, To>(
  expression: InMemoryExpression<From>,
  bind: (ref: From) => To,
): InMemoryExpression<To> {
  const cache = new WeakMap<InMemoryExpression<From>, InMemoryExpression<To>>();
  function visit(expression: InMemoryExpression<From>): InMemoryExpression<To> {
    const existing = cache.get(expression);
    if (existing !== undefined) {
      return existing;
    }
    const result = bindInstruction(expression, bind, visit);
    cache.set(expression, result);
    return result;
  }
  return visit(expression);
}

function bindInstruction<From, To>(
  expression: InMemoryExpression<From>,
  bind: (ref: From) => To,
  visit: (expression: InMemoryExpression<From>) => InMemoryExpression<To>,
): InMemoryExpression<To> {
  if ('column' in expression) {
    return { column: { ref: bind(expression.column.ref) } };
  }
  if ('literal' in expression) {
    // The executor reads a planned execution parameter for each execution,
    // so the published plan holds its index without the planning value.
    return boundExecutionValue(expression);
  }
  if ('parameter' in expression) {
    return expression;
  }
  if ('fragment' in expression) {
    const { code, arguments: operands } = expression.fragment;
    return { fragment: { code, arguments: operands.map((operand) => visit(operand)) } };
  }
  if ('duration_shift' in expression) {
    return {
      duration_shift: {
        ...expression.duration_shift,
        expression: visit(expression.duration_shift.expression),
      },
    };
  }
  if ('calendar_shift' in expression) {
    return {
      calendar_shift: {
        ...expression.calendar_shift,
        expression: visit(expression.calendar_shift.expression),
      },
    };
  }
  if ('cast' in expression) {
    return {
      cast: { ...expression.cast, expression: visit(expression.cast.expression) },
    };
  }
  if ('in' in expression) {
    return {
      in: {
        ...expression.in,
        expression: visit(expression.in.expression),
        items: expression.in.items.map((item) => visit(item)),
      },
    };
  }
  if ('coalesce' in expression) {
    return {
      coalesce: {
        expressions: expression.coalesce.expressions.map((value) => visit(value)),
      },
    };
  }
  if ('add' in expression) {
    return {
      add: {
        ...expression.add,
        left: visit(expression.add.left),
        right: visit(expression.add.right),
      },
    };
  }
  if ('subtract' in expression) {
    return {
      subtract: {
        ...expression.subtract,
        left: visit(expression.subtract.left),
        right: visit(expression.subtract.right),
      },
    };
  }
  if ('multiply' in expression) {
    return {
      multiply: {
        ...expression.multiply,
        left: visit(expression.multiply.left),
        right: visit(expression.multiply.right),
      },
    };
  }
  if ('divide' in expression) {
    return {
      divide: {
        ...expression.divide,
        left: visit(expression.divide.left),
        right: visit(expression.divide.right),
      },
    };
  }
  if ('modulo' in expression) {
    return {
      modulo: {
        ...expression.modulo,
        left: visit(expression.modulo.left),
        right: visit(expression.modulo.right),
      },
    };
  }
  if ('to_string' in expression) {
    return {
      to_string: {
        ...expression.to_string,
        expression: visit(expression.to_string.expression),
      },
    };
  }
  if ('list' in expression) {
    return {
      list: {
        ...expression.list,
        elements: expression.list.elements.map((element) => visit(element)),
      },
    };
  }
  if ('list_concat' in expression) {
    return {
      list_concat: {
        ...expression.list_concat,
        arrays: expression.list_concat.arrays.map((array) => visit(array)),
      },
    };
  }
  if ('list_slice' in expression) {
    return {
      list_slice: {
        source: visit(expression.list_slice.source),
        offset: boundExecutionValue(expression.list_slice.offset),
      },
    };
  }
  if ('list_has' in expression) {
    const { source, needle } = expression.list_has;
    return { list_has: { source: visit(source), needle: visit(needle) } };
  }
  if ('map' in expression) {
    return { map: { arguments: expression.map.arguments.map((operand) => visit(operand)) } };
  }
  if ('map_from_arrays' in expression) {
    const { keys, items } = expression.map_from_arrays;
    return { map_from_arrays: { keys: visit(keys), items: visit(items) } };
  }
  if ('map_element' in expression) {
    const { source, lookup, missing } = expression.map_element;
    return { map_element: { source: visit(source), lookup: visit(lookup), missing } };
  }
  if ('abs' in expression) {
    return {
      abs: { ...expression.abs, expression: visit(expression.abs.expression) },
    };
  }
  if ('replace_all' in expression) {
    const { source, needle, replacement } = expression.replace_all;
    return {
      replace_all: {
        source: visit(source),
        needle: visit(needle),
        replacement: visit(replacement),
      },
    };
  }
  if ('starts_with' in expression) {
    const { source, prefix } = expression.starts_with;
    return { starts_with: { source: visit(source), prefix: visit(prefix) } };
  }
  if ('truth' in expression) {
    return { truth: { expression: visit(expression.truth.expression) } };
  }
  if ('case' in expression) {
    return {
      case: {
        nulls_equal: expression.case.nulls_equal,
        operand: expression.case.operand === null ? null : visit(expression.case.operand),
        branches: expression.case.branches.map((branch) => ({
          when: visit(branch.when),
          then: visit(branch.then),
        })),
        otherwise: visit(expression.case.otherwise),
      },
    };
  }
  if ('compare' in expression) {
    return {
      compare: {
        ...expression.compare,
        left: visit(expression.compare.left),
        right: visit(expression.compare.right),
      },
    };
  }
  if ('and' in expression) {
    return {
      and: {
        left: visit(expression.and.left),
        right: visit(expression.and.right),
      },
    };
  }
  if ('or' in expression) {
    return {
      or: {
        left: visit(expression.or.left),
        right: visit(expression.or.right),
      },
    };
  }
  if ('not' in expression) {
    return { not: { expression: visit(expression.not.expression) } };
  }
  if ('is_null' in expression) {
    return { is_null: { expression: visit(expression.is_null.expression) } };
  }
  if ('epoch_millis' in expression) {
    return {
      epoch_millis: { expression: visit(expression.epoch_millis.expression) },
    };
  }
  if ('from_epoch_millis' in expression) {
    return {
      from_epoch_millis: {
        expression: visit(expression.from_epoch_millis.expression),
      },
    };
  }
  if ('iso_timestamp' in expression) {
    return {
      iso_timestamp: { expression: visit(expression.iso_timestamp.expression) },
    };
  }
  if ('concat' in expression) {
    return {
      concat: {
        arguments: expression.concat.arguments.map((value) => visit(value)),
      },
    };
  }
  if ('sha256_hex' in expression) {
    return {
      sha256_hex: { expression: visit(expression.sha256_hex.expression) },
    };
  }
  if ('json_document' in expression) {
    return { json_document: { source: visit(expression.json_document.source) } };
  }
  if ('json_text' in expression) {
    return {
      json_text: {
        ...expression.json_text,
        document: visit(expression.json_text.document),
        path: boundPath(expression.json_text.path),
      },
    };
  }
  if ('json_exists' in expression) {
    return {
      json_exists: {
        ...expression.json_exists,
        document: visit(expression.json_exists.document),
        path: boundPath(expression.json_exists.path),
      },
    };
  }
  if ('json_length' in expression) {
    return {
      json_length: {
        ...expression.json_length,
        document: visit(expression.json_length.document),
        path: boundPath(expression.json_length.path),
      },
    };
  }
  if ('json_integer' in expression) {
    return {
      json_integer: {
        ...expression.json_integer,
        document: visit(expression.json_integer.document),
        path: boundPath(expression.json_integer.path),
      },
    };
  }
  if ('json_array_text' in expression) {
    return {
      json_array_text: {
        ...expression.json_array_text,
        document: visit(expression.json_array_text.document),
        path: boundPath(expression.json_array_text.path),
      },
    };
  }
  if ('json_boolean' in expression) {
    return {
      json_boolean: {
        ...expression.json_boolean,
        document: visit(expression.json_boolean.document),
        path: boundPath(expression.json_boolean.path),
      },
    };
  }
  return {
    encode_route_segment: { expression: visit(expression.encode_route_segment.expression) },
  };
}

/**
 * `value`, or a read of its execution parameter when it is a constant that
 * holds an execution parameter's index.
 */
function boundExecutionValue(value: InMemoryExecutionValue): InMemoryExecutionValue {
  if ('literal' in value) {
    const index = value.literal.parameter;
    return index === undefined ? value : { parameter: { index } };
  }
  return value;
}

/** `path` with each key bound by {@link boundExecutionValue}; `path` itself when no key changes. */
function boundPath(path: readonly InMemoryExecutionValue[]): readonly InMemoryExecutionValue[] {
  let bound: InMemoryExecutionValue[] | null = null;
  for (let index = 0; index < path.length; index++) {
    const key = path[index]!;
    const next = boundExecutionValue(key);
    if (next !== key) {
      bound ??= path.slice(0, index);
    }
    if (bound !== null) {
      bound.push(next);
    }
  }
  return bound ?? path;
}

/** Bind the operand expressions inside a window-function value. */
function bindWindowValue<From, To>(
  value: InMemoryWindowValue<From>,
  bind: (expression: InMemoryExpression<From>) => InMemoryExpression<To>,
): InMemoryWindowValue<To> {
  if ('row_number' in value) {
    return { row_number: {} };
  }
  if ('count' in value) {
    return {
      count: {
        expression: value.count.expression === null ? null : bind(value.count.expression),
      },
    };
  }
  return { sum: { expression: bind(value.sum.expression) } };
}
