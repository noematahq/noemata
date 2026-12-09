import type { Logger } from '@noemata/telemetry/logger';

/** The watcher was configured with more exclusions than FSEvents accepts. */
export class WatcherExclusionLimitError extends Error {
  constructor(root: string, exclude: readonly string[], limit: number) {
    super(
      `Cannot watch ${root} with ${exclude.length} excluded directories ` +
        `(${exclude.join(', ')}): FSEvents accepts at most ${limit}.`,
    );
    this.name = 'WatcherExclusionLimitError';
  }

  static is(error: unknown): error is WatcherExclusionLimitError {
    return error instanceof WatcherExclusionLimitError;
  }
}

/**
 * Watch-limit exhaustion codes across backends: `EMFILE`/`ENFILE` when the
 * process or system runs out of open-file slots (e.g. macOS `ulimit -n`),
 * and `ENOSPC` when Linux's inotify `max_user_watches` is reached.
 */
const WATCH_LIMIT_CODES = new Set(['EMFILE', 'ENFILE', 'ENOSPC']);

/**
 * Log a watcher error. For a watch-limit error, emit an actionable hint
 * (raise the OS limit) instead of a raw stack and return `true` so callers
 * can degrade gracefully rather than crash. Returns `false` for any other
 * error (logged as-is, caller decides).
 */
export function logWatchError(logger: Logger | undefined, root: string, error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code !== undefined && WATCH_LIMIT_CODES.has(code)) {
    logger?.error(
      `File-watch limit reached watching ${root} (${code}). The open-file / inotify-watch ` +
        `limit is too low for this tree — raise it (macOS: \`ulimit -n 10240\`; Linux: ` +
        `\`sysctl fs.inotify.max_user_watches=524288\`) and restart.`,
    );
    return true;
  }
  logger?.error(error as Error, `watcher error watching ${root}`);
  return false;
}
