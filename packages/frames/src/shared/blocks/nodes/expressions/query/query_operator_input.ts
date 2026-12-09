import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type {
  QueryTagInput,
  QueryTagOperatorInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import { QueryOperatorTextError } from './query_errors.ts';

/**
 * Collapse a query tag's operator invocation, `[from, props]`, to the
 * standalone input `{ ...props, from }`.
 *
 * The injected value reaches the query through the same inline-`from`
 * mechanism a written `from:` uses — compiled and bound as an external table —
 * so an operator step runs the query it would have run with the relation
 * named. Every query tag folds the same way; only its options type differs.
 */
export function normalizeQueryOperatorInput<TOptions>(
  tag: string,
  input: QueryTagInput<TOptions> | [Expression, QueryTagOperatorInput<TOptions>],
): QueryTagInput<TOptions> {
  if (!Array.isArray(input)) {
    return input;
  }
  const [from, props] = input;
  if (typeof props !== 'object' || props === null || 'sql' in props) {
    throw new QueryOperatorTextError(tag);
  }
  return { ...props, from } as QueryTagInput<TOptions>;
}
