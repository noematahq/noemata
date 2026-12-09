import { isAbortError } from '@noemata/std/abort.ts';
import { recordException } from '../shared/tracing/record_exception.ts';

const SCOPE = '@noemata/browser';

/**
 * Install global `error` and `unhandledrejection` handlers that route
 * uncaught exceptions through {@link recordException}. Abort errors are
 * suppressed — they are expected control flow, not failures.
 *
 * Returns a teardown that removes both listeners.
 */
export function registerGlobalErrorHandlers(): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  const onError = (event: ErrorEvent): void => {
    if (event.error instanceof Error && !isAbortError(event.error)) {
      recordException(event.error, SCOPE);
    }
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason;
    if (reason instanceof Error && !isAbortError(reason)) {
      recordException(reason, SCOPE);
    }
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}
