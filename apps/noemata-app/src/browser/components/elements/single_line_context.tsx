import { createContext } from 'react';

/**
 * Whether the subtree must stay on one line, such as a `@element/kv` value
 * cell. A text without an authored `white_space` then keeps to one line and
 * ends in an ellipsis when it does not fit.
 */
export const SingleLineContext = createContext<boolean>(false);
