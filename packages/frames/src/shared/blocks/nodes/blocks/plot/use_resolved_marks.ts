import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  PLOT2_CHANNEL_KEYS,
  type PlotMarkType,
  type PlotScalelessMark,
  type ResolvedMarkChannels,
  type ResolvedPlotScalelessMark,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import {
  applyRebuilt,
  collectKeys,
  useResolvedExpressions,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { InvalidChannelValueError } from './plot_errors.ts';

/**
 * The mark keys the reducer resolves. Every channel, plus the series `label` and
 * the gap `fill` beside them.
 *
 * `from` and `where` are deliberately absent. A `from` expression is the data
 * source itself — `buildMarkQuery` either injects it as an external table or
 * lets it name a view table, and resolving it here would evaluate the query
 * twice. A `where` travels into the structured query the builder emits, whose
 * own walk lifts it out; resolving it here would inline the predicate before
 * the query could push it down.
 */
const RESOLVED_KEYS = [...PLOT2_CHANNEL_KEYS, 'label', 'fill'] as const;

/**
 * Substitute every expressible channel (and series label) for the literal it
 * resolves to, so `buildMarkQuery` and `lowerPlotMark` — which read channels as
 * SQL text and as element bindings — never see an expression.
 *
 * Paths are prefixed by mark index so each names one position in a
 * variable-length list — that is what an error is attributed to.
 */
export function useResolvedMarks(marks: readonly PlotScalelessMark[]): ResolvedPlotScalelessMark[] {
  return useResolvedExpressions(
    (collect) => {
      const plans = marks.map((mark, index) => {
        const { type, value } = fromExternalVariant(mark) as {
          type: PlotMarkType;
          value: Record<string, unknown>;
        };
        return {
          type,
          value,
          rebuilders: collectKeys(collect, value, RESOLVED_KEYS, `${index}.`),
        };
      });

      return (resolved) =>
        plans.map(({ type, value, rebuilders }) => {
          const channels = applyRebuilt(value, rebuilders, resolved);
          for (const key of PLOT2_CHANNEL_KEYS) {
            assertChannelValue(type, key, channels[key]);
          }
          assertFillValue(type, channels.fill);
          return { [type]: channels as ResolvedMarkChannels } as ResolvedPlotScalelessMark;
        });
    },
    [marks],
  );
}

/**
 * A channel admits `{ literal }`, so its slot accepts every object-producing
 * expression — including the query expressions, which yield a table. The schema
 * cannot tell those apart, so the check lands here, on the resolved value.
 *
 * Without it a table is filtered out as "not a column" and the mark renders
 * empty, or the object reaches the renderer as a channel: a wrong chart with no
 * diagnostic either way.
 */
/**
 * The gap `fill` resolves like a channel, but its vocabulary is two values
 * rather than a column reference, so an expression that yields anything else is
 * reported here instead of reaching densify as a fill nobody can write.
 */
function assertFillValue(mark: string, value: unknown): void {
  if (value !== undefined && value !== null && value !== 0) {
    throw new InvalidChannelValueError(mark, 'fill', value);
  }
}

function assertChannelValue(mark: string, channel: string, value: unknown): void {
  if (value === undefined) {
    return;
  }
  for (const entry of Array.isArray(value) ? value : [value]) {
    const isSpec =
      typeof entry === 'string' ||
      typeof entry === 'number' ||
      (typeof entry === 'object' && entry !== null && 'literal' in entry);
    if (!isSpec) {
      throw new InvalidChannelValueError(mark, channel, entry);
    }
  }
}
