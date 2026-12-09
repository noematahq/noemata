import omit from 'lodash-es/omit.js';
import { switchMap } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type { BlockContextProps } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_schema.ts';
import { useDeclaredId } from '../../../runtime/hooks/use_declared_id.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useResetErroredNodesOn } from '../../../runtime/hooks/use_reset_errored_nodes_on.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { FILTER_CONTEXT_KEY, FilterContext } from '../../../runtime/filter_context.ts';
import { TimerangeClockContext } from '../../../runtime/timerange_clock.ts';
import { TIMERANGE_CONTEXT_KEY, TimerangeContext } from '../../../runtime/timerange_context.ts';
import type { NodeResolution } from '../../../runtime/reducer.ts';
import { timerangeEvaluationEntry, timerangeScopeEntries } from '../../seed_timerange.ts';
import { frameParamsContextExtend } from '../../../frame_params_context.ts';
import { useColorScaleContextEntries } from '../color_scale/use_color_scale_context_entries.ts';
import { useFilterContextEntries } from '../filter_context/use_filter_context_entries.ts';
import {
  frameEngineContextEntries,
  useFrameTemplateRegistry,
  useFrameTimerangeEntries,
  useResolvedFrame,
} from '../frame/use_resolved_frame.ts';
import { usePublishContext } from './use_extended_values.ts';

/** Creates a child context from authored bindings and optional frame and timerange settings. */
export default {
  reduce(props: BlockContextProps): NodeResolution {
    useDeclaredId(props.id);
    const children = useWithBlock(props);

    const resolvedFrame = useResolvedFrame(props.frame);
    // A `frame` opens a scope onto another view, so the surrounding filters
    // stay out. `filters` alone nests a scope over the same view.
    const filterEntries = useFilterContextEntries(props.frame != null || props.filters != null, {
      inherit: props.frame == null,
      seed: props.filters,
    });
    const colorScaleEntries = useColorScaleContextEntries(props.frame != null);
    const timerangeEntries = useFrameTimerangeEntries(resolvedFrame);
    const templateRegistry = useFrameTemplateRegistry(resolvedFrame);
    const clock = useAsyncValue(useOptionalContext(TimerangeClockContext));

    const { extend, order } = useMemo<{ extend: ContextExtend; order: readonly string[] }>(() => {
      // Who fills `_timerange`, in precedence order: the authored `timerange`
      // option, an authored `extend` entry for the same slot, then the frame's
      // implicit `settings.default_timerange`. Only the first two are *owned*
      // (an `extend` key is stripped where it collides with an owned one), so
      // the implicit seed must stand aside for a declaration rather than
      // shadow it.
      const timerangeSlot: ContextExtend = props.timerange
        ? timerangeScopeEntries(
            expr('@expr/state', { defaults: expr('@expr/timerange', props.timerange) }),
            clock,
          )
        : props.extend && TIMERANGE_CONTEXT_KEY in props.extend
          ? // The authored entry fills the window slot, but it still opens a
            // scope, so it takes an evaluation tracker of its own.
            timerangeEvaluationEntry(clock)
          : timerangeEntries;

      // Engine slots depend on nothing authored, so they lead.
      const owned: ContextExtend = {
        ...(resolvedFrame && templateRegistry !== null
          ? frameEngineContextEntries(resolvedFrame, templateRegistry)
          : null),
        ...filterEntries,
        ...colorScaleEntries,
        ...timerangeSlot,
      };
      const authored: ContextExtend = omit(
        {
          ...(resolvedFrame ? frameParamsContextExtend(resolvedFrame.frame.params) : null),
          ...props.extend,
        },
        Object.keys(owned),
      );
      // Derived here rather than read back off the merged object: JS hoists
      // integer-like keys, so an authored key named `"0"` would otherwise
      // compile ahead of the engine slots it may resolve.
      return {
        extend: { ...owned, ...authored },
        order: [...Object.keys(owned), ...Object.keys(authored)],
      };
    }, [
      props.extend,
      resolvedFrame,
      templateRegistry,
      filterEntries,
      colorScaleEntries,
      timerangeEntries,
      props.timerange,
      clock,
    ]);

    const context = usePublishContext(extend, { order });

    // The two ambient query inputs a block can fail on and never recover from
    // on its own. Watched only where this context *declares* them, so each
    // scope is watched once, by its publisher — and read back from the
    // published context, so it covers every route in (the `timerange` option,
    // `@block/page`'s seed, `@block/filter_context`, an authored `extend`).
    useResetErroredNodesOn(
      useMemo(
        () => (TIMERANGE_CONTEXT_KEY in extend ? context.value$(TimerangeContext) : null),
        [context, extend],
      ),
    );
    useResetErroredNodesOn(
      useMemo(
        () =>
          FILTER_CONTEXT_KEY in extend
            ? context.value$(FilterContext).pipe(switchMap((api) => api.allFilters$))
            : null,
        [context, extend],
      ),
    );

    return {
      children,
      context,
    };
  },
};
