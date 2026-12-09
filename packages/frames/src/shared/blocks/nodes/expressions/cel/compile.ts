import type { ASTNode, ParseResult } from '@marcbachmann/cel-js';
import { Environment } from '@marcbachmann/cel-js';
import type { DataType } from '@uwdata/flechette';
import { CELSyntaxError } from './cel_errors.ts';
import { compileNodeWithCSE } from './compile_node.ts';
import { extractAggregates, type AggregateBinding } from './extract_aggregates.ts';
import { planCommonSubexpressions } from './extract_common.ts';
import { extractCELIdentifiers } from './extract_identifiers.ts';
import { lowerIdentifierCalls } from './lower_identifier_calls.ts';
import { resolveOutputType } from './resolve_output_type.ts';
import type { CELSchema } from './schema.ts';
import { celTypeToArrow } from './types.ts';
import {
  validateCELAggregates,
  validateCELAggregateTypes,
  validateCELFunctions,
  validateCELIdentifiers,
} from './validate.ts';

/**
 * A parsed, compiled CEL expression. The AST has been walked to:
 *
 * - extract every top-level identifier (`identifiers`) so callers can
 *   discover which surrounding-context bindings need to be resolved
 *   before evaluation,
 * - and produce a closure tree that's invoked per row via
 *   {@link CompiledCELExpression.evaluate}.
 *
 * Pass a `CompiledCELExpression` around (instead of re-parsing per
 * emission); call `evaluate` directly for the per-row hot path, and
 * `check(schema)` once per (compiled, schema) pair to derive the
 * Arrow output type.
 */
export interface CompiledCELExpression {
  readonly expression: string;
  /** The parsed AST, with `id("…")` lowered to bare identifier nodes. */
  readonly ast: ASTNode;
  readonly identifiers: ReadonlySet<string>;
  /**
   * Aggregates lifted out of the expression at compile time — folded once
   * per evaluation, then bound into the row context. Empty for pure
   * per-row expressions. See {@link extractAggregates}.
   */
  readonly aggregates: readonly AggregateBinding[];
  /**
   * Evaluate the compiled closure against a per-row context. `ctx` is
   * mutated by the caller to bind column cells / context-variable
   * values; callers in hot paths share a single object across rows
   * and rewrite the cell entries in place.
   */
  evaluate(ctx: Record<string, unknown>): unknown;
  /**
   * Validate the expression against `schema` and resolve the Arrow
   * output type. Throws a {@link CELUnknownIdentifierError},
   * {@link CELUnknownFunctionError}, or {@link CELArityError} for
   * structural errors.
   */
  check(schema: CELSchema): CheckedCELExpression;
}

/**
 * A {@link CompiledCELExpression} that's been checked against a
 * particular {@link CELSchema}. Adds `outputType` (the Arrow type the
 * row evaluator's results should land in) and `referencedColumns`
 * (the subset of `identifiers` that resolve to schema columns —
 * everything else is a context-variable / built-in binding).
 */
interface CheckedCELExpression extends CompiledCELExpression {
  readonly outputType: DataType;
  readonly referencedColumns: ReadonlySet<string>;
}

/**
 * Parse a CEL expression and compile it into a reusable
 * {@link CompiledCELExpression}. Schema-independent — undeclared
 * identifiers are tolerated; type validation happens at
 * `check(schema)` / runtime against actual cell values.
 */
export function compileCEL(expression: string): CompiledCELExpression {
  const env = baseEnvironment();
  let parseResult: ParseResult;
  try {
    parseResult = env.parse(expression);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CELSyntaxError(expression, message, { cause: err });
  }
  // Validate function calls up-front — schema-independent so the
  // closure tree we're about to build can rely on STDLIB lookups
  // succeeding. Identifier validation needs a schema and runs later
  // in `check`.
  validateCELFunctions(expression, parseResult.ast);
  validateCELAggregates(expression, parseResult.ast);
  // Lower `id("…")` to a bare identifier node before anything reads the
  // AST, so every stage below treats it as an inline identifier.
  const ast = lowerIdentifierCalls(expression, parseResult.ast);
  const identifiers = extractCELIdentifiers(ast);
  // Lift aggregates to synthetic ids so the per-row compiler only sees
  // ordinary identifiers; the originals stay on `ast` for type resolution
  // and identifier validation. Pass `identifiers` so synthetic ids can't
  // collide with a real column / context variable in the row context.
  const { ast: evalAst, bindings: aggregates } = extractAggregates(ast, identifiers);
  // Lift repeated non-trivial subexpressions to memoized slots so each is
  // evaluated once per row (e.g. `json(x)` shared across `json(x).a` and
  // `json(x).b`). Same reserved set as aggregates — synthetic ids share
  // the row context and must avoid the user's identifiers.
  const cse = planCommonSubexpressions(evalAst, identifiers);
  const closure = compileNodeWithCSE(evalAst, cse);

  const evaluate = (ctx: Record<string, unknown>): unknown => closure(ctx);

  const check = (schema: CELSchema): CheckedCELExpression => {
    validateCELIdentifiers(expression, ast, schema);
    validateCELAggregateTypes(expression, ast, schema);
    const referencedColumns = new Set<string>();
    for (const name of identifiers) {
      if (name in schema.columns) {
        referencedColumns.add(name);
      }
    }
    // Lower the resolved CEL type to a concrete Arrow type for column
    // build. `DYN` becomes the Null sentinel — runtime inference — so
    // behavior is unchanged until the boundary learns to encode
    // structured values (Phase 2).
    const outputType = celTypeToArrow(resolveOutputType(ast, schema));
    return {
      expression,
      ast,
      identifiers,
      aggregates,
      evaluate,
      check,
      outputType,
      referencedColumns,
    };
  };

  return { expression, ast, identifiers, aggregates, evaluate, check };
}

let _baseEnvironment: Environment | undefined;

/**
 * Curated base environment used for every parse. Registers our
 * stdlib function signatures so cel-js's parser accepts call sites
 * for `coalesce`, `if_else`, `is_null`, etc. Variables are *not*
 * registered here — they're handled by the custom evaluator at
 * runtime against the actual source.
 */
function baseEnvironment(): Environment {
  if (!_baseEnvironment) {
    const env = new Environment({});

    env.registerFunction('is_null(dyn): bool', () => true);
    env.registerFunction('coalesce(dyn, dyn): dyn', () => null);
    env.registerFunction('if_else(dyn, dyn, dyn): dyn', () => null);
    env.registerFunction('json(dyn): dyn', () => null);

    _baseEnvironment = env;
  }
  return _baseEnvironment;
}
