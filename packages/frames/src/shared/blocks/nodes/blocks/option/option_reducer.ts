import { BehaviorSubject, of, tap, type Observable } from 'rxjs';
import { ensureError } from '@noemata/std/error.ts';
import type {
  Height,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  ElementOption,
  ElementOptionItem,
} from '@noemata/frames/shared/blocks/nodes/blocks/option/option_element.ts';
import type { BlockOptionInput } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import { OPTION_SEARCH_CONTEXT_KEY } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { createStateSetter, useState } from '../../../runtime/hooks/use_state.ts';
import { createInspectableElementReducer } from '../../../util/reducer_helpers.ts';
import { sizedBoundary } from '../inspectable/inspectable.ts';
import { resolveOptionItems, type OptionItemsSource } from './resolve_option_items.ts';

/** The props of the authored `single` or `multiple` variant. */
function optionProps(props: BlockOptionInput) {
  return 'multiple' in props ? props.multiple : props.single;
}

/**
 * Reducer for `@block/option`.
 *
 * `options` resolve eagerly by default, so the closed trigger always has the
 * selected item's title/icon. With `lazy` they compile only while the
 * dropdown is open — with the block's search text bound into the expression's
 * scope as `_search` — and the last resolved list is retained after close
 * (and shown while a re-open revalidates).
 */
const reducer = createInspectableElementReducer<BlockOptionInput, ElementOption>(
  (props) => {
    const multiple = 'multiple' in props;
    const bag = optionProps(props);

    const [selected, setSelected] = useBindableState<string | string[]>(
      bag.selected,
      multiple ? [] : '',
    );
    const [open, setOpen] = useState(false);

    // Keep search text in a plain subject so lazy option expressions can read
    // it from their scope as `_search`.
    const search$ = useMemo(() => new BehaviorSubject(''), []);
    const setInput = useMemo(
      () =>
        createStateSetter<string, string>(
          () => search$.value,
          (next) => search$.next(next),
        ),
      [search$],
    );
    const input = useAsyncValue(useObservable(search$));

    const { width, height, padding } = bag;
    const lazy = bag.lazy === true;
    const searchable = Boolean(bag.searchable);
    // Lazy option sets are never fully known, so they cannot guarantee a
    // minimum-one-selection contract. The schema rejects `lazy` with
    // `clearable: false`.
    const clearable = lazy || Boolean(bag.clearable);
    const [resolvedPadding, searchPlaceholder, emptyLabel, resolvedWidth, resolvedHeight] =
      useAsyncValue([
        useExpressionValue<Spacing>(padding),
        useExpressionValue<string>(
          typeof bag.searchable === 'object' ? bag.searchable.placeholder : undefined,
        ),
        useExpressionValue<string>(
          typeof bag.clearable === 'object' ? bag.clearable.empty_label : undefined,
        ),
        useExpressionValue<Width>(width),
        useExpressionValue<Height>(height),
      ]);

    const placeholder$ = useMemo(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      return compile(bag.placeholder, compilationContext);
    }, [bag.placeholder]);

    // Retain the last resolved list for closed dropdowns and while an open
    // dropdown revalidates its options.
    const lastResolvedRef = useRef<ElementOptionItem[]>([]);

    const resolvedItems$ = useMemo(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();

      const resolveItems = (source$: Observable<OptionItemsSource>) =>
        resolveOptionItems(compile, compilationContext, source$).pipe(
          tap((items) => {
            lastResolvedRef.current = items;
          }),
          abortableShareReplay(),
        );

      if (lazy) {
        if (!open) {
          return of(lastResolvedRef.current);
        }
        return resolveItems(
          compile<OptionItemsSource>(
            'options:lazy',
            bag.options,
            new Map([[OPTION_SEARCH_CONTEXT_KEY, search$]]),
          ).pipe(abortableShareReplay()),
        );
      }
      return resolveItems(
        compile<OptionItemsSource>('options:eager', bag.options, compilationContext).pipe(
          abortableShareReplay(),
        ),
      );
      // Include `open` in the dependencies only when lazy loading is enabled,
      // so toggling the dropdown does not resubscribe the eager pipeline.
    }, [bag.options, lazy, lazy && open, search$]);

    // The control needs its placeholder before it can render, so the placeholder
    // suspends. Option loading and errors remain control state, keeping the
    // control interactive while the dropdown displays status.
    const options$ = useObservable(resolvedItems$);
    const placeholder = useAsyncValue(useObservable(placeholder$));

    const loading = options$.state === 'pending';
    const error = options$.state === 'rejected' ? ensureError(options$.error) : undefined;
    const resolvedOptions =
      options$.state === 'resolved' ? options$.value : lastResolvedRef.current;

    const display = bag.display ?? 'full';
    // Icon-only triggers have no text input, so search is disabled.
    const search = !searchable || display === 'icon_only' ? 'none' : lazy ? 'external' : 'client';

    const element: ElementOption = {
      '@element/option': {
        ...(placeholder != null && { placeholder }),
        ...(searchPlaceholder !== undefined && { searchPlaceholder }),
        ...(emptyLabel !== undefined && { emptyLabel }),
        multiple,
        selected,
        setSelected,
        input,
        setInput,
        options: resolvedOptions,
        search,
        clearable,
        display,
        loading,
        ...(error != null && { error }),
        open,
        setOpen,
        ...(resolvedWidth !== undefined && { width: resolvedWidth }),
        ...(resolvedHeight !== undefined && { height: resolvedHeight }),
        ...(resolvedPadding !== undefined && { padding: resolvedPadding }),
      },
    };

    return element;
  },
  (props) => sizedBoundary(optionProps(props)),
);

export default reducer;
