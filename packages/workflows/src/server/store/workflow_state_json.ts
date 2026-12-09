import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { safeJSONParse } from '@noemata/std/safe_json_parse.ts';
import { InvalidWorkflowStateError } from './workflow_store_errors.ts';

/** Parse a persisted workflow-state object and attribute malformed input to its path. */
export function parseWorkflowStateJSON<T extends object>(text: string, path: string): T {
  const parsed = safeJSONParse(text);
  if (!isPlainObject(parsed)) {
    throw new InvalidWorkflowStateError(
      path,
      new Error(parsed === undefined ? 'not valid JSON' : 'not a JSON object'),
    );
  }
  return parsed as T;
}
