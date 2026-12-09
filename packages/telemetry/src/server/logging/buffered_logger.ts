import type { LogLevel, Logger, LogMethod, LogRecord } from '../../shared/logging/logger.ts';

interface BufferedEntry {
  level: LogLevel;
  args: unknown[];
}

/**
 * Where each level goes when draining to the console — see `flushToConsole`.
 *
 * The console is the deliberate choice here, not an oversight: this path exists
 * precisely for when no logger could be built, so it must not depend on one.
 * Each entry calls through to `console` rather than capturing the method, so a
 * host (or test) that replaces `console.*` is still honoured at write time.
 */
/* eslint-disable no-console */
const CONSOLE_METHOD: Record<LogLevel, (...args: unknown[]) => void> = {
  trace: (...args) => console.debug(...args),
  debug: (...args) => console.debug(...args),
  info: (...args) => console.info(...args),
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
  fatal: (...args) => console.error(...args),
};
/* eslint-enable no-console */

/**
 * A Logger-compatible object that buffers log calls until a real logger
 * is attached via `attach()`. Once attached, all buffered entries are
 * replayed in order, and future calls are proxied directly.
 *
 * This solves the initialization ordering problem: config loading needs
 * a logger, but the telemetry SDK (which creates the real logger) needs
 * config to initialize.
 */
export class BufferedLogger implements Logger {
  private buffer: BufferedEntry[] = [];
  private target: Logger | undefined;
  private draining = false;

  /**
   * Replay all buffered log entries and start proxying future calls.
   */
  attach(logger: Logger): void {
    this.target = logger;
    for (const entry of this.buffer) {
      const method = logger[entry.level] as (...args: unknown[]) => void;
      method.apply(logger, entry.args);
    }
    this.buffer = [];
  }

  /**
   * Last-resort drain to the console, for a process dying before any real
   * logger could attach — a failure inside telemetry init itself is the case
   * that matters, since {@link attach} is what it was on its way to reaching.
   * Without this the buffer holds the only record of why the process is exiting
   * and is discarded with it, leaving no diagnostics at all.
   *
   * A no-op once attached: {@link attach} has already replayed the buffer and
   * later calls proxy straight through, so there is nothing left to drain.
   */
  flushToConsole(): void {
    if (this.target) {
      return;
    }
    // Sticky: buffering again after this would re-create the very gap being
    // closed, since the caller's next act is typically to log why it is dying.
    this.draining = true;
    for (const { level, args } of this.buffer) {
      CONSOLE_METHOD[level](...args);
    }
    this.buffer = [];
  }

  trace: LogMethod = (...args: unknown[]) => {
    this.dispatch('trace', args);
  };

  debug: LogMethod = (...args: unknown[]) => {
    this.dispatch('debug', args);
  };

  info: LogMethod = (...args: unknown[]) => {
    this.dispatch('info', args);
  };

  warn: LogMethod = (...args: unknown[]) => {
    this.dispatch('warn', args);
  };

  error: LogMethod = (...args: unknown[]) => {
    this.dispatch('error', args);
  };

  fatal: LogMethod = (...args: unknown[]) => {
    this.dispatch('fatal', args);
  };

  child(_record?: LogRecord | string): Logger {
    // BufferedLogger doesn't support child loggers — calls are buffered
    // at the root level. Once attached, child loggers should be obtained
    // from the real logger.
    return this;
  }

  isLogLevelEnabled(_level: LogLevel): boolean {
    if (this.target) {
      return this.target.isLogLevelEnabled(_level);
    }
    // While buffering, assume all levels are enabled so nothing is dropped
    return true;
  }

  private dispatch(level: LogLevel, args: unknown[]): void {
    if (this.target) {
      const method = this.target[level] as (...a: unknown[]) => void;
      method.apply(this.target, args);
      return;
    }
    if (this.draining) {
      CONSOLE_METHOD[level](...args);
      return;
    }
    this.buffer.push({ level, args });
  }
}
