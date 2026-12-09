import { map } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  ElementSwitch,
  ElementSwitchCase,
} from '@noemata/frames/shared/blocks/nodes/blocks/switch/switch_element.ts';
import type { BlockSwitchInput } from '@noemata/frames-schema/blocks/nodes/blocks/switch/switch_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { combineLatestOrEmpty } from '../../../util/combine_latest_or_empty.ts';
import { createInspectableElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useCompiledExpressions } from '../../../runtime/hooks/use_compiled_expressions.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';

/**
 * Reducer for `@block/switch`.
 *
 * The interactive mirror of `@block/case`: the single top-level key names a
 * read/write context slot (resolved via `@expr/context_state`), and the case
 * map's keys are the values the control writes, each with a segment label.
 * Selecting a segment writes its value to the slot; a `@block/case` (or a
 * query) bound to the same slot reacts. When the slot resolves read-only
 * (not a writable `Subject`) the control disables.
 */
export default createInspectableElementReducer<BlockSwitchInput, ElementSwitch>((props) => {
  const key = Object.keys(props)[0];
  const caseMap = props[key];

  const binding = useMemo(() => expr('@expr/context_state', key), [key]);
  const [selected, setSelected] = useBindableState<string>(binding);

  const entries = useMemo(() => Object.entries(caseMap), [caseMap]);
  const labels = useCompiledExpressions<string>(
    entries.map(([, label], index) => ({ path: `case:${index.toString()}`, expression: label })),
    [entries],
    useReadableContext(),
  );

  const cases$ = useMemo(
    () =>
      combineLatestOrEmpty(
        labels.map((label$, index) =>
          label$.pipe(map((label): ElementSwitchCase => ({ value: entries[index]![0], label }))),
        ),
      ),
    [labels, entries],
  );

  const cases = useAsyncValue(useObservable(cases$));

  return {
    '@element/switch': {
      selected: selected ?? '',
      setSelected,
      cases,
    },
  };
});
