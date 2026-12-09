import { describeValue } from '@noemata/table/describe_value.ts';

/**
 * The value given to `@expr/from_expression_json` is neither an expression,
 * JSON text holding one, nor `null`.
 */
export class InvalidExpressionJSONError extends Error {
  readonly value: unknown;

  constructor(value: unknown, options?: { cause?: unknown }) {
    super(
      `@expr/from_expression_json expected an expression or JSON text holding one, but got ` +
        `${describeValue(value)}.`,
      options,
    );
    this.name = 'InvalidExpressionJSONError';
    this.value = value;
  }

  static is(error: unknown): error is InvalidExpressionJSONError {
    return error instanceof InvalidExpressionJSONError;
  }
}
