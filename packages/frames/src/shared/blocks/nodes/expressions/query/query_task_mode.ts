import { createContextKey } from '../../../runtime/context/context_key.ts';

/**
 * How an in-flight query affects rendering.
 *
 * - `'blocking'` (the default) — a query compiled by a block suspends that
 *   block during each execution. A query compiled for a context `extend`
 *   entry suspends blocks that read the entry when it re-executes; the
 *   declaring block keeps rendering.
 * - `'deferred'` — the query does not suspend its readers. Its result still
 *   re-renders them, and settle waits for the query so headless renders
 *   (screenshots, `validate`) capture the result.
 */
export type QueryTaskMode = 'blocking' | 'deferred';

/**
 * Scope marker read by the query executor. Compiling an expression under a
 * context (or `ScopeOverlay`) that binds this key to `'deferred'` makes every
 * query in that compilation subtree run without suspending its readers — the
 * mechanism behind `@block/table` `defer` entries.
 */
export const QueryTaskModeContext = createContextKey<QueryTaskMode>('QueryTaskMode');
