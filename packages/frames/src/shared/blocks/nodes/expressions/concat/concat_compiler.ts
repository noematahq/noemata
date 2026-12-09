import { combinedListExpression } from '../combined_list_expression.ts';

/**
 * `@expr/concat`: the arrays of every input expression, concatenated in
 * order. Each input is evaluated in its own slot, and the output re-emits
 * whenever any input emits.
 */
const ConcatExpression = combinedListExpression((arrays) => arrays.flat());

export default ConcatExpression;
