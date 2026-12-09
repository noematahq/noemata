import { RESOURCE_EXPRESSION_IDS } from '@noemata/frames-schema/db/resources/resource_expression.ts';

/** An expression that is not allowed in a resource definition. */
export class UnsupportedResourceExpressionError extends Error {
  readonly type: string;

  constructor(type: string, options?: ErrorOptions) {
    super(
      `Expression "${type}" is not allowed in resources. Allowed expressions: ${RESOURCE_EXPRESSION_IDS.join(', ')}.`,
      options,
    );
    this.name = 'UnsupportedResourceExpressionError';
    this.type = type;
  }

  static is(error: unknown): error is UnsupportedResourceExpressionError {
    return error instanceof UnsupportedResourceExpressionError;
  }
}
