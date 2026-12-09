import {
  AGGREGATE,
  AGGREGATE_ARGUMENTS,
  aggregateOp,
  ARRAY_JOIN,
  CONSTANT,
  codeType,
  FRAGMENT,
  FRAGMENT_ARGUMENTS,
  NAME,
  nameIdentifier,
  OUTPUT,
  PARAMETER,
  READS_BINDING,
  READS_SHADOWED,
} from '../plan/plan_code.ts';
import type { InMemoryLiteral } from '../plan/query_plan.ts';
import type {
  PlanBody,
  PlanExpr,
  UntypedQuery,
  UntypedSource,
  UntypedStatementPlan,
  UntypedWindowColumn,
} from '../plan/untyped_plan.ts';

/**
 * The statement plan `plan` as a tree that does not depend on how its
 * planner numbered records, fragments, bindings and execution parameters:
 * each fragment use is its body applied to its arguments, each binding read
 * holds the binding's body, each value hole holds its value from
 * `parameters`, and a constant has no id. Two planners that plan one
 * statement the same way produce equal trees.
 */
export function expandedPlanView(
  plan: UntypedStatementPlan,
  parameters: readonly InMemoryLiteral[],
): unknown {
  const { code, bindings, fragments } = plan;
  const { ops, values } = code;

  const expression = (at: PlanExpr): unknown => {
    switch (ops[at]) {
      case NAME: {
        const kind = ops[at + 2];
        const reads =
          kind === READS_BINDING
            ? {
                binding: {
                  body: ops[at + 3] === -1 ? null : expression(bindings[ops[at + 3]!]!),
                  column_first: ops[at + 4] === 1,
                },
              }
            : kind === READS_SHADOWED
              ? { shadowed: { projects: ops[at + 3] === -1 ? null : values[ops[at + 3]!] } }
              : { column: null };
        return { name: { identifier: nameIdentifier(code, at), reads } };
      }
      case CONSTANT:
        return { constant: { value: values[ops[at + 1]!], type: codeType(code, at + 2) } };
      case PARAMETER:
        return { parameter: { value: parameters[ops[at + 1]!], type: codeType(code, at + 2) } };
      case AGGREGATE:
        return {
          aggregate: {
            op: aggregateOp(code, at),
            arguments: operands(at, AGGREGATE_ARGUMENTS),
            filter: ops[at + 2] === -1 ? null : expression(ops[at + 2]!),
          },
        };
      case OUTPUT:
        return { output: { index: ops[at + 1] } };
      case ARRAY_JOIN:
        return { array_join: null };
      case FRAGMENT:
        return applied(fragments[ops[at + 1]!]!.body, operands(at, FRAGMENT_ARGUMENTS));
      default:
        return { window: { index: ops[at + 1] } };
    }
  };
  const operands = (at: PlanExpr, first: number): unknown[] => {
    const count = ops[at + first - 1]!;
    const views = new Array<unknown>(count);
    for (let index = 0; index < count; index++) {
      views[index] = expression(ops[at + first + index]!);
    }
    return views;
  };
  const optional = (at: PlanExpr | null): unknown => (at === null ? null : expression(at));
  const window = (column: UntypedWindowColumn): unknown => ({
    op: column.op,
    argument: optional(column.argument),
    partition_by: column.partition_by.map(expression),
    order_by: column.order_by.map((item) => ({ ...item, expression: expression(item.expression) })),
  });
  const source = (input: UntypedSource): unknown => {
    if ('subquery' in input) {
      return { subquery: { ...input.subquery, query: query(input.subquery.query) } };
    }
    if ('join' in input) {
      const { left, right, on, ...rest } = input.join;
      return {
        join: { ...rest, left: source(left), right: source(right), on: optional(on) },
      };
    }
    if ('union_all' in input) {
      return { union_all: { arms: input.union_all.arms.map(query) } };
    }
    return input;
  };
  const query = (input: UntypedQuery): unknown => {
    if ('rows' in input) {
      const { source: from, array_join: arrayJoin, where, items, sorts, ...rest } = input.rows;
      return {
        rows: {
          ...rest,
          source: source(from),
          array_join: optional(arrayJoin),
          where: optional(where),
          items:
            items === null
              ? null
              : items.map((item) =>
                  'name' in item
                    ? { name: { ...item.name, expression: expression(item.name.expression) } }
                    : 'computed' in item
                      ? {
                          computed: {
                            ...item.computed,
                            expression: expression(item.computed.expression),
                            windows: item.computed.windows.map(window),
                          },
                        }
                      : 'window' in item
                        ? { window: { ...item.window, column: window(item.window.column) } }
                        : item,
                ),
          sorts: sorts.map((sort) => ({ ...sort, name: expression(sort.name) })),
        },
      };
    }
    const {
      source: from,
      array_join: arrayJoin,
      keys,
      items,
      where,
      having,
      order_by: orderBy,
      ...rest
    } = input.grouped;
    return {
      grouped: {
        ...rest,
        source: source(from),
        array_join: optional(arrayJoin),
        keys: keys.map(expression),
        items: items.map((item) => ({ ...item, expression: expression(item.expression) })),
        where: optional(where),
        having: optional(having),
        order_by: orderBy.map((item) => ({ ...item, expression: expression(item.expression) })),
      },
    };
  };
  return {
    dialect: plan.dialect,
    settings: plan.settings,
    refusals: plan.refusals,
    query: query(plan.query),
  };
}

/** The fragment body `body` with each `argument` leaf replaced by the argument it reads. */
function applied(body: PlanBody, operands: readonly unknown[]): unknown {
  return 'argument' in body
    ? operands[body.argument.index]
    : {
        apply: {
          op: body.apply.op,
          arguments: body.apply.arguments.map((child) => applied(child, operands)),
        },
      };
}
