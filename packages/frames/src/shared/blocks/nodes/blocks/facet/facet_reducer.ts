import { map } from 'rxjs';
import { ensureError } from '@noemata/std/error.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { normalizeFacetSearch } from '@noemata/frames-schema/blocks/nodes/blocks/facet/facet_schema.ts';
import type { ElementFacet } from '@noemata/frames/shared/blocks/nodes/blocks/facet/facet_element.ts';
import type { BlockFacetInput } from '@noemata/frames-schema/blocks/nodes/blocks/facet/facet_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableSubject$ } from '../../../runtime/hooks/use_bindable_state.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useState } from '../../../runtime/hooks/use_state.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useFieldInFilter } from '../../../runtime/use_field_in_filter.ts';
import type { AutocompleteItem } from '../../expressions/autocomplete/autocomplete_item.ts';

/** Default number of values shown before the cap kicks in. */
const DEFAULT_LIMIT = 5;
const EMPTY_OPTIONS: readonly AutocompleteItem[] = [];

/**
 * Reducer for `@block/facet`.
 *
 * Resolves a field's values via `@expr/autocomplete` and emits `@element/facet`
 * (a checkbox group), and pushes the `<field> IN (…)` predicate into the
 * surrounding `FilterContext`.
 *
 * When `searchable`, the list also gets a search input: the typed text becomes
 * the autocomplete prefix, so the values narrow as the reader types. Either way
 * the values are capped to `limit`, and any currently-selected value outside the
 * search/cap is appended so a selection is never hidden.
 */
export default createBlockToElementReducer<BlockFacetInput, ElementFacet>((props) => {
  const { field, table, title, selected, limit, searchable } = props;
  const { enabled: isSearchable, placeholder } = normalizeFacetSearch(searchable);

  const defaultSelectedExpr = useMemo(() => {
    return expr('@expr/state', { defaults: [] as string[] });
  }, []);
  const selectedExpr = selected ?? defaultSelectedExpr;

  const [selected$, setSelected] = useBindableSubject$<string[]>(selectedExpr, []);

  // Scope the predicate to the table when given; an omitted `table` is view-wide.
  const tables = useMemo(() => (table ? [table] : undefined), [table]);
  useFieldInFilter(field, selected$, { tables });

  // Search text. Drives the autocomplete prefix only when searchable, so a
  // plain facet always lists the field's top values.
  const [input, setInput] = useState('');
  const prefix = isSearchable ? input : '';

  const options$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<AutocompleteItem[]>(
      expr('@expr/autocomplete', { field, value: prefix, ...(table ? { table } : {}) }),
      compilationContext,
    ).pipe(
      map((items) => items.map((item) => ({ title: item.title }))),
      abortableShareReplay(),
    );
  }, [field, prefix, table]);

  const optionsState = useObservable(options$);
  const [resolvedTitle, resolvedLimit, resolvedPlaceholder, selectedSnapshot] = useAsyncValue([
    // `title: false` hides the header outright (e.g. inside an accordion); only a
    // string/expression title needs resolving.
    useExpressionValue<string>(title === false ? undefined : title),
    useExpressionValue<number>(limit),
    useExpressionValue<string>(placeholder),
    useObservable(selected$),
  ]);

  const loading = optionsState.state === 'pending';
  const error = optionsState.state === 'rejected' ? ensureError(optionsState.error) : undefined;
  const resolvedOptions = optionsState.state === 'resolved' ? optionsState.value : EMPTY_OPTIONS;

  const selectedValues = useMemo(() => selectedSnapshot ?? [], [selectedSnapshot]);
  const cap = typeof resolvedLimit === 'number' ? resolvedLimit : DEFAULT_LIMIT;

  // Apply the display cap, but never hide a selected value — append any selected
  // titles outside the capped slice so the user can always unselect.
  const options = useMemo(() => {
    const capped = resolvedOptions.slice(0, cap);
    const shownTitles = new Set(capped.map((option) => option.title));
    return [
      ...capped,
      ...selectedValues
        .filter((value) => !shownTitles.has(value))
        .map((value) => ({ title: value })),
    ];
  }, [resolvedOptions, cap, selectedValues]);

  const listTitle =
    title === false
      ? undefined
      : typeof resolvedTitle === 'string' && resolvedTitle.length > 0
        ? resolvedTitle
        : field;
  const searchPlaceholder =
    typeof resolvedPlaceholder === 'string' ? resolvedPlaceholder : `Search ${field}…`;

  return {
    '@element/facet': {
      ...(listTitle ? { title: listTitle } : {}),
      selected: selectedValues,
      ...(setSelected && { setSelected }),
      options,
      loading,
      ...(error != null && { error }),
      ...(isSearchable && { input, setInput, placeholder: searchPlaceholder }),
    },
  };
});
