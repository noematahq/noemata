import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  invocationStepSchema,
  templateExpressionSchema,
} from '@noemata/frames-schema/effects/template_expression.ts';

type Validator = ReturnType<typeof createValidatorFromSchema>;

/** Built on the first check of each position; serializing either schema is expensive. */
let expressionValidator: Validator | null = null;
let operatorValidator: Validator | null = null;

/**
 * Whether `body` validates as an operator (`@expr/<op>` steps applied to an
 * input) when `asOperator` is true, or as a template expression otherwise.
 */
export function invocable(body: unknown, asOperator: boolean): boolean {
  if (asOperator) {
    operatorValidator ??= createValidatorFromSchema(invocationStepSchema);
    return operatorValidator.validate(body).valid;
  }
  expressionValidator ??= createValidatorFromSchema(templateExpressionSchema);
  return expressionValidator.validate(body).valid;
}
