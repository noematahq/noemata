import type { ValuesType } from 'utility-types';
import type { ExtractVariant } from '@noemata/std/variant.ts';
import type { Expression, ExprId } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';

/** An expression descriptor keyed by its authored expression name. */
export type AbstractExpression = Record<`@expr/${string}`, unknown>;

/**
 * What the runtime takes for a `T`-valued binding — `useCompiler()`'s
 * `compile`, `useExpressionValue`, `useBindableState` and friends: a plain `T`,
 * or any expression at all. They coerce (a non-expression is wrapped as an
 * `@expr/literal`), so `T` describes what they *yield*, not what they admit,
 * and it is inferred from the argument.
 *
 * The escape arm is the {@link Expression} tagged union, deliberately **not**
 * {@link AbstractExpression}. `AbstractExpression` is structural
 * (`Record<\`@expr/${string}\`, unknown>`), so it matches any object with no
 * `@expr/` key at all — including a `Block`. Used here it would swallow the
 * `Block` arm of an `ExpressibleStringOrBlock` during inference and resolve
 * `useExpressionValue(props.title)` to `AsyncValue<string | undefined>`,
 * dropping the case the reducer has to handle.
 *
 * For the same reason there is no `BindableInput<unknown>` overload anywhere:
 * it reduces to `unknown`, so it would match every call and collapse the result
 * to `unknown` before inference ran.
 */
export type BindableInput<T> = Expression | T;

/** Parse an AbstractExpression into its type and input. */
export function parseExpression(expression: AbstractExpression): {
  type: string;
  input: unknown;
} {
  const keys = Object.keys(expression);
  if (keys.length !== 1) {
    throw new Error(
      `Invalid expression: expected exactly one @expr/ key, got ${keys.length} (${keys.join(', ')})`,
    );
  }

  const type = keys[0];
  if (!type.startsWith('@expr/')) {
    throw new Error(`Invalid expression key: "${type}" does not start with "@expr/"`);
  }

  return { type, input: expression[type as keyof AbstractExpression] };
}

/** Check if a value is an AbstractExpression. */
export function isExpression(value: unknown): value is AbstractExpression {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0].startsWith('@expr/');
}

export function expr<T extends ExprId>(
  type: T,
  props: ValuesType<ExtractVariant<Expression, T>>,
): ExtractVariant<Expression, T>;
export function expr<T extends Expression>(expr: T): T;
export function expr(
  ...args: [type: ExprId, props: ValuesType<Expression>] | [type: Expression]
): Expression {
  if (args.length === 1) {
    return args[0];
  }

  const [type, props] = args;

  return { [type]: props } as Expression;
}
