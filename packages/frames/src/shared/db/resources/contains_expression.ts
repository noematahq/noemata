import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';

/** Whether `value` is an expression or holds one in its arrays and object fields. */
export function containsExpression(value: unknown): boolean {
  if (isExpression(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(containsExpression);
  }
  return isPlainObject(value) && Object.values(value).some(containsExpression);
}
