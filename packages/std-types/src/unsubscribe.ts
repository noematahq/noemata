import type { Procedure } from './procedure.ts';

/** Ends a subscription. Calling it again has no effect. */
export type Unsubscribe = Procedure<[], void>;
