import {
  AGGREGATE,
  AGGREGATE_ARGUMENTS,
  aggregateOp,
  ARRAY_JOIN,
  CONSTANT,
  codeType,
  constantLiteral,
  FRAGMENT,
  FRAGMENT_ARGUMENTS,
  NAME,
  nameIdentifier,
  OUTPUT,
  PARAMETER,
  READS_BINDING,
  READS_SHADOWED,
  type PlanCode,
} from '../plan/plan_code.ts';
import type { PlanExpr, UntypedQuery, UntypedSource } from '../plan/untyped_plan.ts';

/**
 * The expression at `at` of `code` as a nested object of its record's
 * fields, for test assertions: `{ name }`, `{ constant }`, `{ parameter }`,
 * `{ aggregate }`, `{ output }`, `{ window }`, `{ array_join }` or
 * `{ fragment }`.
 */
export function planExprView(code: PlanCode, at: PlanExpr): unknown {
  const { ops, values } = code;
  switch (ops[at]) {
    case NAME: {
      const kind = ops[at + 2];
      const reads =
        kind === READS_BINDING
          ? {
              binding: {
                body: ops[at + 3] === -1 ? null : ops[at + 3],
                column_first: ops[at + 4] === 1,
              },
            }
          : kind === READS_SHADOWED
            ? { shadowed: { projects: ops[at + 3] === -1 ? null : values[ops[at + 3]!] } }
            : { column: null };
      return { name: { identifier: nameIdentifier(code, at), reads } };
    }
    case CONSTANT:
      return {
        constant: {
          expression: { literal: constantLiteral(code, at) },
          type: codeType(code, at + 2),
        },
      };
    case PARAMETER:
      return { parameter: { index: ops[at + 1], type: codeType(code, at + 2) } };
    case AGGREGATE:
      return {
        aggregate: {
          op: aggregateOp(code, at),
          arguments: argumentViews(code, at, AGGREGATE_ARGUMENTS),
          filter: ops[at + 2] === -1 ? null : planExprView(code, ops[at + 2]!),
        },
      };
    case OUTPUT:
      return { output: { index: ops[at + 1] } };
    case ARRAY_JOIN:
      return { array_join: null };
    case FRAGMENT:
      return {
        fragment: { index: ops[at + 1], arguments: argumentViews(code, at, FRAGMENT_ARGUMENTS) },
      };
    default:
      return { window: { index: ops[at + 1] } };
  }
}

function argumentViews(code: PlanCode, at: PlanExpr, first: number): unknown[] {
  const count = code.ops[at + first - 1]!;
  const views = new Array<unknown>(count);
  for (let index = 0; index < count; index++) {
    views[index] = planExprView(code, code.ops[at + first + index]!);
  }
  return views;
}

/** `query` with each expression as {@link planExprView} shows it. */
export function untypedQueryView(code: PlanCode, query: UntypedQuery): unknown {
  const view = (at: PlanExpr | null) => (at === null ? null : planExprView(code, at));
  if ('rows' in query) {
    const { source, array_join: arrayJoin, where, items, sorts, ...rest } = query.rows;
    return {
      rows: {
        ...rest,
        source: sourceView(code, source),
        array_join: view(arrayJoin),
        where: view(where),
        items:
          items === null
            ? null
            : items.map((item) =>
                'name' in item
                  ? { name: { ...item.name, expression: view(item.name.expression) } }
                  : 'computed' in item
                    ? { computed: { ...item.computed, expression: view(item.computed.expression) } }
                    : item,
              ),
        sorts: sorts.map((sort) => ({ ...sort, name: view(sort.name) })),
      },
    };
  }
  const {
    source,
    array_join: arrayJoin,
    keys,
    items,
    where,
    having,
    order_by,
    ...rest
  } = query.grouped;
  return {
    grouped: {
      ...rest,
      source: sourceView(code, source),
      array_join: view(arrayJoin),
      keys: keys.map(view),
      items: items.map((item) => ({ ...item, expression: view(item.expression) })),
      where: view(where),
      having: view(having),
      order_by: order_by.map((item) => ({ ...item, expression: view(item.expression) })),
    },
  };
}

function sourceView(code: PlanCode, source: UntypedSource): unknown {
  if ('subquery' in source) {
    return {
      subquery: { ...source.subquery, query: untypedQueryView(code, source.subquery.query) },
    };
  }
  if ('join' in source) {
    const { left, right, on, ...rest } = source.join;
    return {
      join: {
        ...rest,
        left: sourceView(code, left),
        right: sourceView(code, right),
        on: on === null ? null : planExprView(code, on),
      },
    };
  }
  return source;
}
