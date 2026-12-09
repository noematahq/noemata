import { keySelectionExpression } from './key_selection_compiler.ts';

/** `@expr/pick`: keeps the listed keys. */
const PickExpression = keySelectionExpression((key, keys) => keys.has(key));

export default PickExpression;
