import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import {
  isRelativeTimerange,
  resolveRelativeTimerange,
} from '@noemata/std/timerange/timerange_utils.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { BUILTIN_DEFAULT_TIMERANGE } from '../blocks/nodes/seed_timerange.ts';
import { timerangeStateCodec } from '../blocks/runtime/state/state_codecs.ts';
import { seededUrlState, type RenderTimerange } from './build_render_state.ts';

export interface ResolveRenderWindowOptions {
  /** The run's window (`--window`), if one was given. */
  window: RenderTimerange | undefined;
  /** URL state seeded for this render, layered over {@link window}. */
  url: Record<string, string> | undefined;
  /** The route's chain-inherited `settings.default_timerange`, if it declares one. */
  defaultTimerange: ExprTimerangeInput | undefined;
  /**
   * Instant relative bounds resolve against. Defaults to now; a caller
   * resolving several routes passes one instant for all of them, so routes
   * sharing a window compile identical SQL.
   */
  now?: number;
}

/**
 * The absolute window a headless render will read at.
 *
 * The render derives this through `@expr/url_state`, which exists only once a
 * frame boundary has mounted. Live param sampling has to agree with that window
 * *before* the render starts — it must draw a value the render will find rows
 * for — so it reads the same seeded slots through the same codec here.
 */
export function resolveRenderWindow(options: ResolveRenderWindowOptions): AbsoluteTimerange {
  const { window, url, defaultTimerange, now = Date.now() } = options;

  // Through the codec, so the sampler inherits its rules whole — a lone bound
  // decodes to nothing and leaves the route's default in charge, and epoch-ms
  // and ISO bounds are read the way a hand-written link writes them.
  const seeded = timerangeStateCodec.decode(seededUrlState({ window, url }), undefined);
  if (seeded !== undefined) {
    // The codec resolves a relative range against an instant of its own, which
    // would put a different literal in each route's sampling SQL.
    return isRelativeTimerange(seeded)
      ? resolveRelativeTimerange(seeded.from, seeded.to, now)
      : seeded;
  }

  const bounds = defaultTimerange ?? BUILTIN_DEFAULT_TIMERANGE;
  return resolveRelativeTimerange(bounds.from, bounds.to ?? 'now', now);
}
