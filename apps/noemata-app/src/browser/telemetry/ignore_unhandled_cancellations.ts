import { config as rxjsConfig } from 'rxjs';
import { hasAbortCause } from '@noemata/std/abort.ts';
import { isDriverAbortError } from '@noemata/clickhouse/shared/db/driver_abort.ts';

/**
 * The part of zone.js's internal API a patch is handed. Every uncaught error
 * zone.js reports is passed to `onUnhandledError` — both the promises it found
 * rejected with no handler and the errors thrown out of a microtask — and the
 * property is writable, so a patch can wrap it.
 */
interface ZoneAPI {
  onUnhandledError: (error: unknown) => void;
}

interface ZoneGlobal {
  __load_patch(name: string, patch: (global: unknown, zone: unknown, api: ZoneAPI) => void): void;
}

/** The zone.js global, present once the `ZoneContextManager` has been installed. */
function getZone(): ZoneGlobal | undefined {
  return (globalThis as { Zone?: ZoneGlobal }).Zone;
}

/**
 * Whether `error` is a query the app itself cancelled.
 *
 * `hasAbortCause` covers everything our own code rejects a cancelled query
 * with. The ClickHouse driver rejects with a plain `Error` that carries no
 * abort marker, and the reporters below see that error before the engine's
 * query path has normalized it, so it needs its own test.
 */
function isCancellation(error: unknown): boolean {
  return hasAbortCause(error) || isDriverAbortError(error);
}

/**
 * Stop the browser's two unhandled-error reporters logging a cancelled query.
 *
 * Tearing a frame down cancels the queries its panels still have in flight —
 * navigating away, switching a tab, unmounting a panel. Each cancellation
 * rejects a request, and both reporters treat that rejection as a failure
 * nobody handled:
 *
 * - **zone.js** flags a promise as unhandled when it rejects with no handler
 *   attached, and clears the flag once a handler arrives. An `async` function
 *   that returns an already-rejected promise never clears it in time: V8 adopts
 *   the inner promise one microtask after zone.js has queued its report. That
 *   is how `@clickhouse/client-web` rejects an aborted request, so a frame
 *   navigation logs `Error: The user aborted a request.` once per in-flight
 *   panel, for work the query pipeline handled.
 * - **rxjs** routes an error delivered to a subscriber with no error handler to
 *   `config.onUnhandledError`, which by default rethrows it asynchronously.
 *
 * Both reports describe cancellation rather than failure, and their volume
 * buries the query errors that are real. Everything that is not a cancellation
 * is reported as before: zone.js's own reporter still runs, and rxjs still
 * rethrows.
 *
 * Call once, after `initBrowserTelemetry` has installed the
 * `ZoneContextManager` — zone.js has to exist before it can be patched.
 */
export function ignoreUnhandledCancellations(): void {
  const previous = rxjsConfig.onUnhandledError;
  const rxjsHandler = (error: unknown) => {
    if (isCancellation(error)) {
      return;
    }
    if (previous) {
      previous(error);
      return;
    }
    // rxjs's own behaviour when no handler is configured. This runs inside the
    // `setTimeout` that `reportUnhandledError` schedules, so throwing here
    // surfaces the error uncaught, exactly as an unpatched rxjs would.
    throw error;
  };
  rxjsConfig.onUnhandledError = rxjsHandler;

  getZone()?.__load_patch('noemata:ignore-unhandled-cancellations', (_global, _zone, api) => {
    const report = api.onUnhandledError;
    const zoneHandler = (error: unknown) => {
      // A rejected promise is handed over as the rejection itself. Only with
      // `DISABLE_WRAPPING_UNCAUGHT_PROMISE_REJECTION` turned off does zone.js
      // wrap it in an error carrying `rejection`.
      const rejection = (error as { rejection?: unknown } | null)?.rejection ?? error;
      if (isCancellation(rejection)) {
        return;
      }
      report(error);
    };
    api.onUnhandledError = zoneHandler;
  });
}
