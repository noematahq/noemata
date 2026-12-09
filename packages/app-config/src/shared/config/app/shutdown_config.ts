import { DURATION_PATTERN, parseDuration, type Duration } from '@noemata/std/duration.ts';
import { ts } from '@noemata/tinyschema';

/** How the server stops after SIGTERM or SIGINT. */
export interface ShutdownConfig {
  /**
   * How long the server waits for open HTTP requests and in-flight workflow
   * runs to finish after SIGTERM or SIGINT, as a duration such as `20s`. The
   * scheduler admits no new runs during this period. The server aborts
   * remaining runs when the period ends and exits within
   * {@link SHUTDOWN_EXIT_HEADROOM_MS}. The default is `20s`.
   */
  grace_period?: Duration;
}

/** The default `shutdown.grace_period`. */
const DEFAULT_SHUTDOWN_GRACE_PERIOD: Duration = '20s';

/**
 * Time after the grace period for aborting remaining runs, closing shared
 * resources, and flushing telemetry before the server exits.
 */
export const SHUTDOWN_EXIT_HEADROOM_MS = 5_000;

/** `shutdown.grace_period` in milliseconds, with the default applied. */
export function shutdownGracePeriodMs(config: ShutdownConfig): number {
  return parseDuration(config.grace_period ?? DEFAULT_SHUTDOWN_GRACE_PERIOD);
}

export const shutdownConfigSchema = ts.exact<ShutdownConfig>()(
  ts.object(
    { grace_period: ts.string({ pattern: DURATION_PATTERN }) },
    { additionalProperties: false },
  ),
);
