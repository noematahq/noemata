import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { BlockContext } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_schema.ts';
import { OPTION_SEARCH_CONTEXT_KEY } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import type { BlockFieldFilterInput } from '@noemata/frames-schema/blocks/nodes/blocks/field_filter/field_filter_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useSubjectExpression$ } from '../../../runtime/hooks/use_subject.ts';
import { useFieldInFilter } from '../../../runtime/use_field_in_filter.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';

export default createBlockToBlockReducer<BlockFieldFilterInput, BlockContext>((props) => {
  const { field, placeholder, selected, table } = props;

  const defaultSelectedExpr = useMemo(() => {
    return expr('@expr/state', { defaults: [] as string[] });
  }, []);

  // selected fields
  const selected$ = useSubjectExpression$<string[]>(selected || defaultSelectedExpr);

  // Push the current selection into the surrounding FilterContext (if one is in
  // scope); a no-op as a plain local autocomplete when none exists.
  const tables = useMemo(() => (table ? [table] : undefined), [table]);
  useFieldInFilter(field, selected$, { tables });

  const block = useMemo(
    () => ({
      '@block/context': {
        extend: {
          selected: {
            '@expr/raw': selected$,
          },
        },
        '@block/option': {
          multiple: {
            selected: { '@expr/context_state': 'selected' },
            placeholder,
            // A filter control is searched as one gesture; the option block
            // binds its search text into the lazy expression's scope, and
            // `lazy` implies clearable.
            searchable: true,
            lazy: true,
            options: {
              '@expr/autocomplete': {
                field,
                value: {
                  '@expr/get_context': OPTION_SEARCH_CONTEXT_KEY,
                },
                ...(table ? { table } : {}),
              },
            },
          },
        },
      },
    }),
    [field, placeholder, table, selected$],
  );

  return block;
});
