import { timerangeStateCodec } from '@noemata/frames/shared/blocks/runtime/state/state_codecs.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import { BUILTIN_DEFAULT_WINDOW } from '@noemata/frames/shared/blocks/nodes/seed_timerange.ts';
import type { NotebookBlockPrefill } from '../elements/md/pm/block_node.ts';

/**
 * What the user is currently looking at, snapshotted into a new block. The frame
 * in view and an absolute time window become the block's fence metadata
 * (`frame="…" from="…" to="…"`); the body stays an empty `{}` for the user to
 * fill in. Only a prefill — fully editable after.
 */
export interface NotebookBlockContext {
  /**
   * Frame id the main view is showing — already
   * segment-encoded, which is what a `frame` fence carries — or null (no frame
   * in view).
   */
  frameId: string | null;
  /** Absolute window snapshot as ISO strings, or null (no timerange to pin). */
  timerange: { from: string; to: string } | null;
}

/**
 * The current window as an absolute ISO snapshot: decoded from the view's
 * `from`/`to` when present (the raw URL values, which may be relative date
 * math), else the {@link BUILTIN_DEFAULT_WINDOW} (last 15 minutes from now). Pinning
 * absolutes makes the block a snapshot — easy to relax back to a relative window
 * by editing it.
 */
export function timerangeSnapshot(timerange: { from?: unknown; to?: unknown } | null): {
  from: string;
  to: string;
} {
  const resolved =
    (timerange
      ? timerangeStateCodec.decode({ from: timerange.from, to: timerange.to }, undefined)
      : null) ?? resolveRelativeTimerange(BUILTIN_DEFAULT_WINDOW, 'now');
  return { from: new Date(resolved.start).toISOString(), to: new Date(resolved.end).toISOString() };
}

/**
 * Build the attributes for a new block from the given context: an empty `{}`
 * body plus the frame and pinned window as fence metadata. The cursor lands
 * inside the body for the user to start authoring the block immediately.
 */
export function buildBlockPrefill(context: NotebookBlockContext): NotebookBlockPrefill {
  const { frameId, timerange } = context;
  return {
    source: '{}',
    ...(frameId && { frame: frameId }),
    ...(timerange && { from: timerange.from, to: timerange.to }),
  };
}
