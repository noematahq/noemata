import type { LogMethod, Logger } from './logger.ts';

const noop: LogMethod = () => {};

/**
 * A logger that drops every record. For code that needs a `Logger` and has
 * nothing to say through it: tests, benchmarks, and paths that own their
 * user surface already (a wizard writing through its own prompts).
 */
export const SILENT_LOGGER: Logger = {
  trace: noop,
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  fatal: noop,
  child: () => SILENT_LOGGER,
  isLogLevelEnabled: () => false,
};
