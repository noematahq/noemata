import type { FrameParam } from '@noemata/frames-schema/document/frame_definition.ts';

/**
 * Maps a sampled tuple to frame parameters, keyed by parameter name. Returns
 * `null` when the tuple omits a parameter column, since the values cannot
 * identify a route instance.
 */
export function tupleToParams(
  tuple: Record<string, string>,
  params: readonly FrameParam[],
): Record<string, string> | null {
  const values: Record<string, string> = {};
  for (const { name, column } of params) {
    const resolved = tuple[column];
    if (resolved === undefined) {
      return null;
    }
    values[name] = resolved;
  }
  return values;
}
