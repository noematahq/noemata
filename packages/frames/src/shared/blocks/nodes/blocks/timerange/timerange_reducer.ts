import type { TimeInterval, Timerange } from '@noemata/std/timerange/timerange_types.ts';
import {
  isRelativeTimerange,
  resolveRelativeTimerange,
} from '@noemata/std/timerange/timerange_utils.ts';
import {
  carryComparison,
  comparisonOptions,
  withComparison,
} from '@noemata/std/timerange/timerange_comparison.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  Height,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  ElementTimerange,
  ElementTimerangeComparison,
} from '@noemata/frames/shared/blocks/nodes/blocks/timerange/timerange_element.ts';
import type { BlockTimerangeInput } from '@noemata/frames-schema/blocks/nodes/blocks/timerange/timerange_schema.ts';
import { createInspectableElementReducer } from '../../../util/reducer_helpers.ts';
import { sizedBoundary } from '../inspectable/inspectable.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import {
  TIMERANGE_CONTEXT_KEY,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import type { StateSetter } from '../../../runtime/hooks/use_state.ts';

export type { Timerange };

/** Default binding: the shared `_timerange` slot (seeded upstream). */
const DEFAULT_TIMERANGE = expr('@expr/context_state', TIMERANGE_CONTEXT_KEY);

const EMPTY_BINDING_MESSAGE =
  '@block/timerange resolved an empty binding; bind it to a seeded timerange slot.';

/**
 * Reducer for `@block/timerange`.
 *
 * Binds the picker to a writable timerange `Subject`. Defaults to the
 * shared `_timerange` slot via `@expr/context_state`, whose value is
 * seeded upstream by `@expr/state`/`@expr/url_state` with `@expr/timerange`
 * as its default. A read-only binding yields no setter (the picker can't
 * be opened); an empty binding is a setup error and throws.
 *
 * A new window keeps the current comparison offset, matched to its width by
 * `carryComparison`. With `comparison: true` the element also gets the
 * offsets available for the window and a setter for the offset.
 */
export default createInspectableElementReducer<BlockTimerangeInput, ElementTimerange>((props) => {
  const { width, height, padding } = props;

  const [timerange, setTimerange] = useBindableState<Timerange>(
    props.timerange ?? DEFAULT_TIMERANGE,
  );

  // Set the scope's instant to the current time before publishing the window.
  // Resolve a relative window against that instant so queries and later pages
  // sharing the host's clock use the same bounds. Without an evaluation, keep
  // the bounds resolved by the picker.
  const evaluation = useAsyncValue(useOptionalContext(TimerangeEvaluationContext));
  const setTimerangeAndInvalidate = useMemo((): StateSetter<Timerange> | undefined => {
    if (!setTimerange) {
      return undefined;
    }
    return (next) => {
      evaluation?.invalidate();
      setTimerange((previous) => {
        const window = typeof next === 'function' ? next(previous) : next;
        const resolved =
          evaluation && isRelativeTimerange(window)
            ? { ...window, ...resolveRelativeTimerange(window.from, window.to, evaluation.now) }
            : window;
        return carryComparison(resolved, previous);
      });
    };
  }, [setTimerange, evaluation]);

  const setComparison = useMemo(() => {
    if (!setTimerange) {
      return undefined;
    }
    return (comparison: TimeInterval | undefined) => {
      setTimerange((previous) => {
        // The element only renders for a resolved binding; see the check below.
        if (previous === undefined) {
          throw new Error(EMPTY_BINDING_MESSAGE);
        }
        return withComparison(previous, comparison);
      });
    };
  }, [setTimerange]);

  const [resolvedPadding, resolvedWidth, resolvedHeight] = useAsyncValue([
    useExpressionValue<Spacing>(padding),
    useExpressionValue<Width>(width),
    useExpressionValue<Height>(height),
  ]);

  // Keyed on the window's width, the only input `comparisonOptions` reads, so
  // the element keeps one props object while the window moves.
  const windowWidth = timerange === undefined ? undefined : timerange.end - timerange.start;
  const comparison = useMemo((): ElementTimerangeComparison | undefined => {
    if (!props.comparison || !setComparison || windowWidth === undefined) {
      return undefined;
    }
    return { options: comparisonOptions({ start: 0, end: windowWidth }), setComparison };
  }, [props.comparison, setComparison, windowWidth]);

  if (timerange === undefined) {
    throw new Error(EMPTY_BINDING_MESSAGE);
  }

  return {
    '@element/timerange': {
      timerange,
      setTimerange: setTimerangeAndInvalidate,
      ...(comparison !== undefined && { comparison }),
      ...(resolvedWidth !== undefined && { width: resolvedWidth }),
      ...(resolvedHeight !== undefined && { height: resolvedHeight }),
      ...(resolvedPadding !== undefined && { padding: resolvedPadding }),
    },
  };
}, sizedBoundary);
