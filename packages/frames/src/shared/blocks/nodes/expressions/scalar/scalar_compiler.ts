import { coerceScalar } from '../../../../values/lift.ts';
import { mapExpression } from '../../../runtime/expressions/map_expression.ts';

/** `@expr/scalar`: each value of its input, coerced to a scalar. */
const ScalarExpression = mapExpression(coerceScalar);

export default ScalarExpression;
