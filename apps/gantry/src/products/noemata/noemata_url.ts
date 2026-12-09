import type { ScenarioContext, ScenarioTarget } from '../../scenarios/scenario.ts';

/**
 * The URL Noemata serves a frame at.
 *
 * `frame` is the route under `@frames/` as it appears in the URL and may carry a
 * query of its own — the `@opentelemetry` hub picks its tab from `section`. The
 * window is appended as epoch-ms `from` / `to`, the convention Noemata's frame
 * runtime decodes.
 */
export function noemataFrameUrl(frame: string, { origin, range }: ScenarioContext): ScenarioTarget {
  const url = new URL(`/@frames/${frame}`, origin);
  url.searchParams.set('from', String(range.from_ms));
  url.searchParams.set('to', String(range.to_ms));
  return { url: url.toString() };
}
