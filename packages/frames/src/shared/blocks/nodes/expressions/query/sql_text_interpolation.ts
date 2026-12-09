import isPlainObject from 'lodash-es/isPlainObject.js';
import { escapePointerSegment } from '@noemata/cwd/json';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { isTaggedQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { joinTargetEntries, QUERY_JOIN_TAGS } from '@noemata/sql/structured_query.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';

/** Expressions whose output is text built from context values. */
const TEXT_TEMPLATE_EXPRESSIONS: ReadonlySet<string> = new Set(['@expr/handlebars', '@expr/cel']);

/** Expressions that take a structured query body, as an object or as `[from, props]`. */
export const QUERY_BODY_EXPRESSIONS: ReadonlySet<string> = new Set([
  '@expr/query',
  '@expr/unbound_query',
  '@expr/range_query',
  '@expr/timeseries_query',
  '@expr/paired_query',
  '@expr/grouping_set',
]);

/**
 * Expressions whose input never resolves into the surrounding slot: a nested
 * query evaluates to a table, and a literal returns its input unevaluated.
 */
const OPAQUE_EXPRESSIONS: ReadonlySet<string> = new Set([
  ...QUERY_BODY_EXPRESSIONS,
  '@expr/literal',
  '@expr/raw',
]);

/** Query body fields whose resolved value is spliced into the statement as SQL text. */
export const SQL_TEXT_FIELDS = ['select', 'where', 'group_by', 'order_by'] as const;

/** A text-template expression found where its output would become SQL text. */
export interface SQLTextInterpolation {
  /** JSON pointer of the expression, under the pointer passed to the walk. */
  pointer: string;
  /** The expression's tag, e.g. `@expr/handlebars`. */
  expression: string;
}

/**
 * The text-template expressions (`@expr/handlebars`, `@expr/cel`) inside one SQL
 * text field. The walk descends through other expressions, such as the branches
 * of an `@expr/case`, and skips the `parameters` of a `{ sql, parameters }`
 * fragment, whose values are bound rather than spliced. An expression that reads
 * a template from a context entry or an `@expr/use` reference is not found.
 */
export function findSQLTextInterpolations(value: unknown, pointer: string): SQLTextInterpolation[] {
  const found: SQLTextInterpolation[] = [];
  visit(value, pointer, NO_FIELDS, found);
  return found;
}

/**
 * The text-template expressions in a paired query's `background`, which holds
 * `{ select }` or `{ timerange }` or an expression that resolves to one. The
 * paired query resolves `background` before it builds its queries, so a
 * template anywhere in it would reach `select` as resolved SQL text. Fields
 * named `timerange`, which hold time bounds, are skipped.
 */
export function findBackgroundInterpolations(
  background: unknown,
  pointer: string,
): SQLTextInterpolation[] {
  const found: SQLTextInterpolation[] = [];
  visit(background, pointer, TIME_BOUND_FIELDS, found);
  return found;
}

const NO_FIELDS: ReadonlySet<string> = new Set();
const TIME_BOUND_FIELDS: ReadonlySet<string> = new Set(['timerange']);

function visit(
  value: unknown,
  pointer: string,
  skipped: ReadonlySet<string>,
  found: SQLTextInterpolation[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => visit(item, `${pointer}/${index}`, skipped, found));
    return;
  }
  if (!isPlainObject(value)) {
    return;
  }
  if (isExpression(value)) {
    const { type, input } = parseExpression(value);
    const at = `${pointer}/${escapePointerSegment(type)}`;
    if (TEXT_TEMPLATE_EXPRESSIONS.has(type)) {
      found.push({ pointer: at, expression: type });
    } else if (!OPAQUE_EXPRESSIONS.has(type)) {
      visit(input, at, skipped, found);
    }
    return;
  }
  const fields = value as Record<string, unknown>;
  const isFragment = 'sql' in fields;
  for (const [key, child] of Object.entries(fields)) {
    if (skipped.has(key) || (isFragment && key === 'parameters')) {
      continue;
    }
    visit(child, `${pointer}/${escapePointerSegment(key)}`, skipped, found);
  }
}

/**
 * The text-template expressions in the SQL text fields of a query expression's
 * input, including those of tagged subqueries in `from`, a `union_all` arm, a
 * join's `from`, a `with` entry's `cte`, and a paired query's `background`.
 */
export function findQueryBodyInterpolations(
  input: unknown,
  pointer: string,
): SQLTextInterpolation[] {
  const found: SQLTextInterpolation[] = [];
  visitBody(input, pointer, found);
  return found;
}

function visitBody(input: unknown, pointer: string, found: SQLTextInterpolation[]): void {
  // The operator form `[from, props]` carries its body in `props`.
  if (Array.isArray(input)) {
    visitBody(input[1], `${pointer}/1`, found);
    return;
  }
  if (!isPlainObject(input)) {
    return;
  }
  const body = input as Record<string, unknown>;
  for (const field of SQL_TEXT_FIELDS) {
    if (field in body) {
      visit(body[field], `${pointer}/${field}`, NO_FIELDS, found);
    }
  }
  visitSubquery(body.from, `${pointer}/from`, found);
  if (Array.isArray(body.union_all)) {
    body.union_all.forEach((arm, index) => {
      visitSubquery(arm, `${pointer}/union_all/${index}`, found);
    });
  }
  for (const tag of QUERY_JOIN_TAGS) {
    if (body[tag] === undefined) {
      continue;
    }
    for (const { target, segment } of joinTargetEntries(body[tag])) {
      if (isPlainObject(target)) {
        const at = segment === '' ? `${pointer}/${tag}` : `${pointer}/${tag}/${segment}`;
        visitSubquery((target as { from?: unknown }).from, `${at}/from`, found);
      }
    }
  }
  if (isPlainObject(body.with)) {
    for (const [name, entry] of Object.entries(body.with as Record<string, unknown>)) {
      if (isPlainObject(entry)) {
        visitSubquery(
          (entry as { cte?: unknown }).cte,
          `${pointer}/with/${escapePointerSegment(name)}/cte`,
          found,
        );
      }
    }
  }
  if ('background' in body) {
    visit(body.background, `${pointer}/background`, TIME_BOUND_FIELDS, found);
  }
}

function visitSubquery(value: unknown, pointer: string, found: SQLTextInterpolation[]): void {
  if (isTaggedQuery(value)) {
    const { type, value: body } = fromExternalVariant(value);
    visitBody(body, `${pointer}/${type}`, found);
  }
}
