import type { ASTNode } from '@marcbachmann/cel-js';
import type { DataType } from '@uwdata/flechette';
import { Type } from '@uwdata/flechette';
import { dictionaryValueType } from '@noemata/table/value_codec.ts';
import { isCELAggregate, resolveAggregator } from './aggregates.ts';
import {
  CELAggregateError,
  CELArityError,
  CELTypeError,
  CELUnknownFunctionError,
  CELUnknownIdentifierError,
} from './cel_errors.ts';
import { resolveOutputType } from './resolve_output_type.ts';
import type { CELSchema } from './schema.ts';
import { STDLIB } from './stdlib.ts';
import { isDyn, type CELType } from './types.ts';

/**
 * Curated-function arity table. Entries here mirror the registrations
 * in `cel/compile.ts`'s base environment and the implementations in
 * `cel/stdlib.ts`. Listed separately from STDLIB so the validator can
 * reject wrong-arity calls *before* the row evaluator runs — at which
 * point a wrong-arity call would just produce silent garbage.
 *
 * `has` is a CEL macro (not a STDLIB function), but our row evaluator
 * intercepts it; treat it like a 1-arg function here. `dyn` and
 * `is_null` likewise. `id` is a macro too — it never reaches the row
 * evaluator, having been lowered to a bare identifier by
 * `lower_identifier_calls.ts` — but it's listed so a call site is
 * arity-checked and shows up in the "available" hint.
 */
const FUNCTION_ARITIES: Readonly<Record<string, readonly number[]>> = Object.freeze({
  has: [1],
  id: [1],
  is_null: [1],
  dyn: [1],
  coalesce: [2],
  if_else: [3],
  int: [1],
  double: [1],
  string: [1],
  bool: [1],
  size: [1],
  json: [1],
});

/**
 * Validate every function call site in the AST. Schema-independent —
 * runs at `compileCEL` time so unknown / wrong-arity calls surface
 * before the closure tree is built. Throws
 * {@link CELUnknownFunctionError} or {@link CELArityError}.
 */
export function validateCELFunctions(expression: string, ast: ASTNode): void {
  walkCalls(ast, (name, arity) => validateFunctionCall(expression, name, arity));
}

/**
 * Validate every identifier reference in the AST against `schema`.
 * Schema-aware — runs at `check(schema)` time. Throws
 * {@link CELUnknownIdentifierError} for names that aren't columns,
 * context-vars, or built-ins.
 *
 * Static type checking is *not* attempted here — incompatible operand
 * types surface at runtime as {@link CELTypeError}.
 */
export function validateCELIdentifiers(expression: string, ast: ASTNode, schema: CELSchema): void {
  const known = new Set<string>([
    ...Object.keys(schema.columns),
    ...Object.keys(schema.contextVars ?? {}),
  ]);
  walkIds(ast, (name) => {
    if (!known.has(name)) {
      throw new CELUnknownIdentifierError(
        expression,
        name,
        'expected a column name or a context-bound identifier',
      );
    }
  });
}

/**
 * Reject nested aggregates (`mean(mean(x))`, `mean(x + mean(y))`).
 * Schema-independent — runs at `compileCEL` time alongside
 * {@link validateCELFunctions}. An aggregate's argument is a per-row
 * sub-expression folded once into a scalar; an aggregate nested inside it
 * has no meaning for a single-pass column fold. Throws
 * {@link CELAggregateError}.
 */
export function validateCELAggregates(expression: string, ast: ASTNode): void {
  walk(ast, false);

  function walk(node: ASTNode, insideAggregate: boolean): void {
    if (node.op === 'call') {
      const [name, args] = node.args;
      if (isCELAggregate(name)) {
        if (insideAggregate) {
          throw new CELAggregateError(
            expression,
            name,
            'an aggregate cannot be nested inside another aggregate',
          );
        }
        for (const arg of args) {
          walk(arg, true);
        }
        return;
      }
    }
    walkChildren(node.args, (child) => walk(child, insideAggregate));
  }
}

/**
 * Reject an aggregate over a statically non-numeric argument
 * (`mean(some_string_column)`). Schema-aware — runs at `check(schema)`.
 * Only fires when the argument type is *known* and non-numeric; `dyn` /
 * unknown args defer to runtime, matching the pipeline's "static where we
 * can, runtime otherwise" stance. Throws {@link CELTypeError}.
 */
export function validateCELAggregateTypes(
  expression: string,
  ast: ASTNode,
  schema: CELSchema,
): void {
  forEachNode(ast, (node) => {
    if (node.op !== 'call') {
      return;
    }
    const [name, args] = node.args;
    const aggregator = resolveAggregator(name);
    if (!aggregator || args.length !== 1 || !expectsNumeric(aggregator.inputType)) {
      return;
    }
    const argType = resolveOutputType(args[0], schema);
    if (!isNumericOrUnknown(argType)) {
      throw new CELTypeError(`call:${name}`, [typeLabel(argType)], expression);
    }
  });
}

/**
 * Walk every `call` / `rcall` node in the AST, invoking
 * `onCall(name, arity)` for each. Independent of identifier
 * resolution so it can be reused without a schema.
 */
function walkCalls(node: ASTNode, onCall: (name: string, arity: number) => void): void {
  switch (node.op) {
    case 'call': {
      const [name, args] = node.args;
      onCall(name, args.length);
      for (const arg of args) walkCalls(arg, onCall);
      return;
    }
    case 'rcall': {
      const [name, receiver, args] = node.args;
      onCall(name, args.length);
      walkCalls(receiver, onCall);
      for (const arg of args) walkCalls(arg, onCall);
      return;
    }
    case '.':
    case '.?': {
      walkCalls(node.args[0], onCall);
      return;
    }
    case 'map': {
      for (const [k, v] of node.args as readonly [ASTNode, ASTNode][]) {
        walkCalls(k, onCall);
        walkCalls(v, onCall);
      }
      return;
    }
    default:
      walkChildren(node.args, (child) => walkCalls(child, onCall));
  }
}

/**
 * Walk every bare-identifier (`id`) node in the AST, invoking
 * `onId(name)` for each. Field-access keys (`.field` / `.?field`) are
 * static strings — not identifiers in this sense — and aren't
 * visited.
 */
function walkIds(node: ASTNode, onId: (name: string) => void): void {
  switch (node.op) {
    case 'id': {
      onId(node.args);
      return;
    }
    case 'call': {
      const [, args] = node.args;
      for (const arg of args) walkIds(arg, onId);
      return;
    }
    case 'rcall': {
      const [, receiver, args] = node.args;
      walkIds(receiver, onId);
      for (const arg of args) walkIds(arg, onId);
      return;
    }
    case '.':
    case '.?': {
      walkIds(node.args[0], onId);
      return;
    }
    case 'map': {
      for (const [k, v] of node.args as readonly [ASTNode, ASTNode][]) {
        walkIds(k, onId);
        walkIds(v, onId);
      }
      return;
    }
    default:
      walkChildren(node.args, (child) => walkIds(child, onId));
  }
}

function walkChildren(value: unknown, visit: (node: ASTNode) => void): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) walkChildren(item, visit);
    return;
  }
  if ('op' in (value as Record<string, unknown>)) {
    visit(value as ASTNode);
  }
}

function validateFunctionCall(expression: string, name: string, actualArity: number): void {
  if (isCELAggregate(name)) {
    if (actualArity !== 1) {
      throw new CELArityError(expression, name, [1], actualArity);
    }
    return;
  }
  const expected = FUNCTION_ARITIES[name];
  if (!expected) {
    if (!(name in STDLIB)) {
      throw new CELUnknownFunctionError(
        expression,
        name,
        `not in the curated stdlib (available: ${Object.keys(FUNCTION_ARITIES).sort().join(', ')})`,
      );
    }
    return;
  }
  if (!expected.includes(actualArity)) {
    throw new CELArityError(expression, name, expected, actualArity);
  }
}

/** Visit `node` and every descendant AST node, pre-order. */
function forEachNode(node: ASTNode, visit: (node: ASTNode) => void): void {
  visit(node);
  walkChildren(node.args, (child) => forEachNode(child, visit));
}

/** The aggregator folds numeric cells (its `step` expects Int/Float). */
function expectsNumeric(type: DataType): boolean {
  return type.typeId === Type.Int || type.typeId === Type.Float;
}

/** Numeric, or no concrete static type (`DYN` / Null) — defer to runtime. */
function isNumericOrUnknown(type: CELType): boolean {
  if (isDyn(type)) return true;
  return type.typeId === Type.Int || type.typeId === Type.Float || type.typeId === Type.Null;
}

function typeLabel(type: CELType): string {
  if (isDyn(type)) return 'dyn';
  // Name what the cells read as: a dictionary column of strings should
  // report `string`, not the dictionary's own type id.
  const valueType = dictionaryValueType(type);
  switch (valueType.typeId) {
    case Type.Utf8:
      return 'string';
    case Type.Bool:
      return 'bool';
    case Type.Float:
      return 'float';
    case Type.Int:
      return 'int';
    default:
      return `type#${valueType.typeId}`;
  }
}
