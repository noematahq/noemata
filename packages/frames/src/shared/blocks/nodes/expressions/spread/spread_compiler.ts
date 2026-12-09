import { combinedListExpression } from '../combined_list_expression.ts';

/** A part that didn't resolve to a plain object contributes no keys. */
function asProperties(part: unknown): Record<string, unknown> {
  return part !== null && typeof part === 'object' && !Array.isArray(part)
    ? (part as Record<string, unknown>)
    : {};
}

/** `@expr/spread`: the parts merged into one object. Later parts win on a duplicate key. */
const SpreadExpression = combinedListExpression(
  (parts) => Object.assign({}, ...parts.map(asProperties)) as Record<string, unknown>,
);

export default SpreadExpression;
