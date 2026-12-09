import { config as rxjsConfig } from 'rxjs';

type ErrorSink = (error: unknown) => void;

/** Error sinks for renders in flight, in registration order. */
const sinks = new Set<ErrorSink>();

/** RxJS handler that preceded the dispatcher. Restored after the last capture ends. */
let previousOnUnhandledError: ErrorSink | null = null;

/**
 * Whether the dispatcher remains installed directly or under a handler that
 * forwards errors to it.
 */
let dispatcherInstalled = false;

// Node emits `unhandledRejection`; browsers use the RxJS handler only.
const nodeProcess = typeof process === 'undefined' ? null : process;

/**
 * Delivers an RxJS unhandled error or a Node unhandled rejection to every render
 * in flight. With no render in flight, it calls the previous RxJS handler or
 * throws when no handler was installed.
 */
function dispatch(error: unknown): void {
  if (sinks.size === 0) {
    if (previousOnUnhandledError) {
      previousOnUnhandledError(error);
      return;
    }
    throw error;
  }
  for (const sink of sinks) {
    sink(error);
  }
}

/**
 * Sends each unhandled error to `sink` until the returned release function is
 * called. The first capture installs process-wide handlers, and the last
 * release removes them. Overlapping captures each receive every error raised
 * while they are open because the handlers cannot identify the source render.
 */
export function captureUnhandledErrors(sink: ErrorSink): () => void {
  if (sinks.size === 0) {
    if (!dispatcherInstalled) {
      previousOnUnhandledError = rxjsConfig.onUnhandledError;
      rxjsConfig.onUnhandledError = dispatch;
      dispatcherInstalled = true;
    }
    nodeProcess?.on('unhandledRejection', dispatch);
  }
  sinks.add(sink);
  return () => {
    if (!sinks.delete(sink) || sinks.size > 0) {
      return;
    }
    // A handler installed over the dispatcher may fall back to it, so the
    // dispatcher then stays installed and forwards to the earlier handler.
    if (rxjsConfig.onUnhandledError === dispatch) {
      rxjsConfig.onUnhandledError = previousOnUnhandledError;
      previousOnUnhandledError = null;
      dispatcherInstalled = false;
    }
    nodeProcess?.off('unhandledRejection', dispatch);
  };
}
