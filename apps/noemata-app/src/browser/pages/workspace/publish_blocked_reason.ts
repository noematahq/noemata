import type { PublishValidation } from './publish_types.ts';

function errorsOf(validation: PublishValidation): number {
  return 'checked' in validation
    ? validation.checked.issues.filter((issue) => issue.severity === 'error').length
    : 0;
}

/**
 * Returns the first reason publishing is blocked, or `null` when it is allowed.
 * Checks conflicts first, then running validations, then errors from completed
 * validations. Publishing runs schema validation, so a prior schema validation
 * is optional.
 */
export function blockedReasonOf(
  conflicts: number,
  schema: PublishValidation,
  online: PublishValidation,
): string | null {
  if (conflicts > 0) {
    return conflicts === 1 ? 'Resolve the conflict first' : `Resolve ${conflicts} conflicts first`;
  }
  if ('checking' in schema || 'checking' in online) {
    return 'Checking your changes…';
  }
  const errors = errorsOf(schema) + errorsOf(online);
  if (errors > 0) {
    return errors === 1 ? 'Fix the error first' : `Fix ${errors} errors first`;
  }
  return null;
}
