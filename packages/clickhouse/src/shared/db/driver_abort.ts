/**
 * The message `@clickhouse/client` and `@clickhouse/client-web` reject an
 * aborted request with. Both build a plain `Error` for it — no `AbortError`
 * name, no `cause` — so the message is the only thing that identifies it.
 */
const DRIVER_ABORT_MESSAGE = 'The user aborted a request.';

/**
 * Whether `error` is the driver's own rejection for a request whose
 * `abort_signal` fired.
 *
 * The engine's query path normalizes this to an `AbortError` (see
 * `createClickHouseDBEngine`), so callers downstream of it should test
 * `hasAbortCause`. Use this where the driver's rejection is observed directly —
 * the browser's unhandled-rejection reporting, which sees it before any of our
 * code does.
 */
export function isDriverAbortError(error: unknown): boolean {
  return error instanceof Error && error.message === DRIVER_ABORT_MESSAGE;
}
