/**
 * Frame files copied into the hosted demo but omitted from new local demo
 * projects. The omitted override enables the `entry_requests` rollup. That
 * rollup speeds up service pages over the hosted demo's days of traces, while
 * its backfill delays a local demo's first start by about a minute.
 */
export const HOSTED_ONLY_FRAME_FILES: readonly string[] = [
  '@opentelemetry/views/traces/acceleration.resources.overrides.json',
];
