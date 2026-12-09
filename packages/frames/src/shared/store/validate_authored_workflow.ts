import { createValidatorFromSchema, ValidationError } from '@noemata/tinyschema';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { authoredWorkflowDefinitionSchema } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { AuthoredWorkflowCheck } from '../workflows/workflow_definition_node.ts';

type Validator = ReturnType<typeof createValidatorFromSchema>;

let cachedValidator: Validator | null = null;

// Serializing the schema takes about 17 ms. Build the validator on first use
// to avoid that cost when the frame store loads.
function getValidator(): Validator {
  cachedValidator ??= createValidatorFromSchema(authoredWorkflowDefinitionSchema);
  return cachedValidator;
}

/** Throws a `ValidationError` with the schema errors when `value` does not match. */
export function assertAuthoredWorkflowDefinition(
  value: unknown,
): asserts value is AuthoredWorkflowDefinition {
  const result = getValidator().validate(value);
  if (!result.valid) {
    throw new ValidationError(result.errors);
  }
}

/** The schema error of `value`, which is no authored workflow definition. */
export function authoredWorkflowDefinitionError(value: unknown): ValidationError {
  return new ValidationError(getValidator().validate(value).errors);
}

/** Returns the checked authored definition or its schema error. */
export function checkAuthoredWorkflowDefinition(value: unknown): AuthoredWorkflowCheck {
  try {
    assertAuthoredWorkflowDefinition(value);
    return { definition: value };
  } catch (error) {
    if (!(error instanceof ValidationError)) {
      throw error;
    }
    return { error };
  }
}
