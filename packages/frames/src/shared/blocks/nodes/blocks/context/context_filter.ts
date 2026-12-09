import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { isQueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { ContextFilter } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_filter.ts';
import type { Filter } from '../../../runtime/filter_context.ts';
import { buildFieldFilter, readFieldFilter } from '../../../runtime/use_field_filter.ts';

/** The runtime {@link Filter} an authored {@link ContextFilter} registers. */
export function contextFilterToFilter(authored: ContextFilter): Filter {
  if (isQueryFragment(authored)) {
    return { expression: authored, label: toFragmentObject(authored).sql };
  }
  if ('field' in authored) {
    const { operator = 'eq', ...field } = authored.field;
    return buildFieldFilter({ ...field, operator });
  }
  const { expression, label, tables } = authored;
  return {
    expression,
    label: label ?? toFragmentObject(expression).sql,
    ...(tables !== undefined && { tables }),
  };
}

/**
 * The authored form of a registered {@link Filter}, in the shortest spelling
 * that keeps its label and tables. `undefined` for an expression built as a
 * query node that is not a column comparison, which has no authored form.
 */
export function filterToContextFilter(filter: Filter): ContextFilter | undefined {
  const { expression, label, tables } = filter;
  if (!isQueryFragment(expression)) {
    const field = readFieldFilter(filter);
    return field === undefined ? undefined : { field };
  }
  const { sql, parameters } = toFragmentObject(expression);
  const fragment: QueryFragment =
    parameters !== undefined && Object.keys(parameters).length > 0 ? { sql, parameters } : sql;
  const labelled = label !== undefined && label !== sql;
  if (!labelled && tables === undefined) {
    return fragment;
  }
  return {
    expression: fragment,
    ...(labelled && { label }),
    ...(tables !== undefined && { tables }),
  };
}
