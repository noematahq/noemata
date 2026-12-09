import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { withComparison } from '@noemata/std/timerange/timerange_comparison.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../blocks/runtime/timerange_context.ts';
import { WINDOW_END_MS, WINDOW_START_MS } from '../fixtures/clock.ts';

/**
 * Wrap `block` in the canonical fixture window, as a host page does.
 *
 * Required, not decorative, wherever the subtree reaches the database: the
 * fixtures sit at fixed timestamps, and a `@block/frame` with no ambient
 * `_timerange` is the outermost frame — it seeds its route's
 * `settings.default_timerange`, a now-relative window the fixtures fall outside,
 * so the query returns an empty range instead of the dataset.
 *
 * @param comparison The window's comparison offset, which `previous_period`
 *   shifts read.
 */
export function inCanonicalWindow(block: AbstractBlock, comparison?: TimeInterval): AbstractBlock {
  return {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: {
          '@expr/literal': withComparison(
            { start: WINDOW_START_MS, end: WINDOW_END_MS },
            comparison,
          ),
        },
      },
      block,
    },
  };
}
