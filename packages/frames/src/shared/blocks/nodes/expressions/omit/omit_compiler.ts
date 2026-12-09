import { keySelectionExpression } from '../pick/key_selection_compiler.ts';

/** `@expr/omit`: drops the listed keys. */
const OmitExpression = keySelectionExpression((key, keys) => !keys.has(key));

export default OmitExpression;
