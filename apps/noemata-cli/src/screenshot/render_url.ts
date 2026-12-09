import { encodeFrameIdSegments } from '@noemata/frames/shared/store/frame_id.ts';
import {
  findMissingLinkParams,
  resolveFrameLinkTarget,
} from '@noemata/frames/shared/store/link_target.ts';

export interface RenderUrlOptions {
  /** Origin the server answers on. */
  serverUrl: string;
  /** Route, which may still carry `{Name}` segments. */
  routeId: string;
  /** Route params — substituted into the path, the remainder becoming query. */
  params: Record<string, string>;
  /** URL state seeded before the render (`tab=latency`, …). */
  urlState: Record<string, string>;
  /** Timerange to render at, as the readable `now-1h` form. */
  window: { from: string; to: string } | undefined;
}

/**
 * The `/render/@frames/…` URL for one capture.
 *
 * Built the same way the app builds an in-app frame link — pattern segments
 * substituted from `params`, the rest becoming query — so a screenshot and a
 * click on the same frame address the same thing.
 */
export function buildRenderUrl(options: RenderUrlOptions): string {
  const { serverUrl, routeId, params, urlState, window: timerange } = options;
  const { segments, query } = resolveFrameLinkTarget(routeId, params);

  // An unbound segment stays literal, so the app would render a frame for an
  // entity that does not exist. `run` samples missing values; screenshot does not.
  const unbound = findMissingLinkParams(routeId, Object.keys(params));
  if (unbound.length > 0) {
    throw new Error(
      `Missing --param for ${unbound.map((name) => `\`${name}\``).join(', ')} in route \`${routeId}\`. ` +
        'Unlike `noemata run`, this command does not sample a missing value from the database, ' +
        'so every dynamic segment must be supplied.',
    );
  }

  const url = new URL(`/render/@frames/${encodeFrameIdSegments(segments)}`, serverUrl);
  // Sorted so the URL is deterministic for a given invocation, which keeps a
  // re-shot screenshot comparable with the one before it.
  const search: Record<string, string> = {
    ...query,
    ...urlState,
    ...(timerange ? { from: timerange.from, to: timerange.to } : {}),
  };
  for (const key of Object.keys(search).sort()) {
    url.searchParams.set(key, search[key]);
  }
  return url.toString();
}
