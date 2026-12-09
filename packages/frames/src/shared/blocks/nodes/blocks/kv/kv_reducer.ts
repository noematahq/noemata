import { combineLatest, of, type Observable } from 'rxjs';
import { isExpression, expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Format } from '@noemata/format/format.ts';
import type { BlockTextInput } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type {
  ExpressibleDataTable,
  ExpressibleFormat,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  ExpressibleTextColor,
  TextColor,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import {
  kvColumnPresentationKey,
  normalizeCellColumn,
  type CellColumnBlock,
  type KVColumn,
} from '@noemata/frames-schema/blocks/nodes/blocks/cell_column.ts';
import { kvSections } from '@noemata/frames-schema/blocks/nodes/blocks/kv/kv_schema.ts';
import type {
  ElementKV,
  ElementKVColumn,
  ElementKVSection,
} from '@noemata/frames/shared/blocks/nodes/blocks/kv/kv_element.ts';
import type { BlockKVInput } from '@noemata/frames-schema/blocks/nodes/blocks/kv/kv_schema.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import { q } from '@noemata/sql/query_node.ts';
import { SHAPE_VALUE, unboundQueryShape } from '../../expressions/query/wrap_shapes.ts';
import { StructuredUnboundQueryNode } from '../../expressions/query/authored_structured_query_node.ts';
import { useQueryNode } from '../../expressions/query/use_query.ts';
import { textBlockWithDefaults, type TextDefaults } from '../text/text_defaults.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useMemoArray } from '../../../runtime/hooks/use_memo_array.ts';
import { useExpression$ } from '../../../runtime/hooks/use_expression.ts';
import { useContext } from '../../../runtime/hooks/use_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { type RowScope, useRowScopes } from '../../../runtime/hooks/use_row_scopes.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { blockTrackCount } from '../block_tracks.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { fromForQuerySlot, type QuerySlotFrom } from '../../expressions/data_table/from_source.ts';
import { resolveColumnPresentation } from '../column_presentation.ts';
import { useResolvedColumnTitles } from '../use_resolved_column_titles.ts';
import { kvValueKey } from './kv_value_key.ts';

const EM_DASH = '—';

/** A record with no scalar columns still needs a stream to unwrap. */
const EMPTY_FORMATS$: Observable<(Format | undefined)[]> = of([]);

/** A scalar column without a record field to read reads `undefined`. */
const UNDEFINED$ = of(undefined);

/**
 * What a scalar column displays: a record field read by name (a string
 * `value`), or an authored expression evaluated with the record's fields bound
 * in context (an expression-valued `value`, or a `template` lowered to an
 * `@expr/handlebars`).
 */
type ScalarValueSource = { field: string } | { expression: Expression };

/** The authored parts of a scalar column. */
interface ScalarColumnSource {
  kind: 'scalar';
  value: ScalarValueSource;
  /** Whether a format applies; a template column renders its text as is. */
  formatted: boolean;
  format?: ExpressibleFormat;
  color?: ExpressibleTextColor;
}

/** A column whose value is a child block. */
interface BlockColumnSource {
  kind: 'block';
  block: Block;
}

type ColumnSource = ScalarColumnSource | BlockColumnSource;

/** A column with its label and format resolved against the record's column metadata. */
interface ColumnPlan {
  label: string | null;
  source: ColumnSource;
  format?: ExpressibleFormat;
}

/** Style of a section header above a plain section. */
const SECTION_TITLE_STYLE: TextDefaults = { size: 'sm', weight: 'bold', white_space: 'nowrap' };
/** Style of a section header when every section in the record has a title. */
const ACCORDION_TITLE_STYLE: TextDefaults = { size: 'sm' };

interface SectionPlan {
  title?: BlockTextInput;
  columns: ColumnPlan[];
}

/** A value is "empty" when there is nothing meaningful to show. */
function isEmptyValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (typeof value === 'number' && !Number.isFinite(value))
  );
}

function formatValue(value: unknown, format: Format | undefined): string {
  // A 64-bit integer column reads as `bigint`; a format takes its number.
  if ((typeof value === 'number' || typeof value === 'bigint') && format) {
    return getFormatter(format)(Number(value));
  }
  return String(value);
}

/** The shape definition of the first row of a relation expression, which every kv block over one binds. */
export const FIRST_ROW_SHAPE = unboundQueryShape(q.cached, {
  from: SHAPE_VALUE,
  limit: 1,
});

/** The first row of `relation`, with the shape definition's lowerings when `relation` is an expression. */
export function firstRowQuery(relation: QuerySlotFrom): StructuredUnboundQueryNode {
  return new StructuredUnboundQueryNode(
    { from: relation, limit: 1 },
    isExpression(relation) ? FIRST_ROW_SHAPE : null,
  );
}

/**
 * Resolve the `from` source to its single-record result. The block owns its
 * query, so `from` is wrapped in an `@expr/unbound_query` with `LIMIT 1` — the
 * same from-slot adaptation `@block/table` uses, pushing the limit down to the
 * DB rather than reading every row and discarding all but the first. The whole
 * table comes back, not just the record: its `columnMeta` carries the format
 * and label each column was declared with. `undefined` while loading.
 */
function useFromTable(from: ExpressibleDataTable): Table | undefined {
  const frameRuntime = useAsyncValue(useContext<FrameRuntime>(FrameRuntimeContext));
  const wrappedFrom = useMemo(
    () =>
      fromForQuerySlot(from, {
        isViewTable: (name) => frameRuntime.frame.view.lowered.relations.has(name),
      }),
    [from, frameRuntime],
  );
  const row$ = useMemo(() => {
    const compilationContext = useReadableContext();
    return useQueryNode(firstRowQuery(wrappedFrom), compilationContext).pipe(
      abortableShareReplay(),
    );
  }, [wrappedFrom]);
  return useAsyncValue(useObservable(row$));
}

/** The authored parts of `column`. */
function columnSource(column: Exclude<KVColumn, string>): ColumnSource {
  if ('value' in column) {
    return {
      kind: 'scalar',
      value:
        typeof column.value === 'string' ? { field: column.value } : { expression: column.value },
      formatted: true,
      format: column.format,
      color: column.color,
    };
  }
  if ('template' in column) {
    return {
      kind: 'scalar',
      value: { expression: expr('@expr/handlebars', column.template) },
      formatted: false,
    };
  }
  const child = extractWithBlock(column as CellColumnBlock);
  return { kind: 'block', block: { [child.type]: child.value } as Block };
}

/**
 * The value stream of the scalar column at `index`. A field reads the record's
 * binding of that field (a missing field yields `undefined`). An expression
 * compiles once in the record's row scope and reads the record's fields from
 * context, so an `@expr/case` over a field yields conditional formatting.
 */
function scalarValue$(
  row: RowScope,
  source: ScalarValueSource,
  index: number,
): Observable<unknown> {
  if ('field' in source) {
    return row.field(source.field) ?? UNDEFINED$;
  }
  return row.compile(`value:${index}`, source.expression);
}

/** Reducer for `@block/kv`. */
export default createVizPanelReducer<BlockKVInput, ElementKV>((input) => {
  const empty = input.empty;
  const sections = useMemo(() => kvSections(input), [input]);

  const fromTable = useFromTable(input.from);
  // `undefined` while loading and when the query yields no rows (the empty state).
  const fromRow = useMemo(() => fromTable?.toRecords()[0], [fromTable]);

  // A row label is plain text, so an expressible column title resolves here —
  // positionally, one group per section. After `useFromTable`, not before: this
  // suspends while a title resolves, and a title has nothing to do with the
  // record, so resolving it first would keep that query from even subscribing.
  const sectionColumns = useMemo(() => sections.map((section) => section.columns), [sections]);
  const sectionTitles = useResolvedColumnTitles(sectionColumns);

  // The record's fields as context bindings. The scope keeps its identity
  // while the record's field names do, so a refreshed record reaches the
  // compiled column expressions as new binding values.
  const records = useMemo(() => (fromRow === undefined ? [] : [fromRow]), [fromRow]);
  const rowScopes = useRowScopes(records);
  const row: RowScope | undefined = rowScopes.scopes[0];
  // A `from` that resolved to no row surfaces the empty state instead of a grid
  // of em-dashes.
  const isEmpty = row === undefined;

  const frameRuntime = useAsyncValue(useContext<FrameRuntime>(FrameRuntimeContext));

  // The authored parts of each column, per section. They depend on the props
  // alone, so the value and color streams below survive a refreshed record.
  const columnSources = useMemo(
    () =>
      sections.map((section) =>
        section.columns.map((rawColumn) => columnSource(normalizeCellColumn(rawColumn))),
      ),
    [sections],
  );

  // Resolve label/format defaults for `field` columns from the column behind
  // the cell — the same metadata `@block/table` reads for its columns.
  const sectionPlans = useMemo((): SectionPlan[] => {
    const keys = sections.flatMap((section) =>
      section.columns.flatMap((rawColumn) => {
        const key = kvColumnPresentationKey(normalizeCellColumn(rawColumn));
        return key !== undefined ? [key] : [];
      }),
    );
    const presentation = resolveColumnPresentation(keys, fromTable, frameRuntime);

    return sections.map((section, sectionIndex): SectionPlan => ({
      ...(section.title !== undefined && { title: section.title }),
      columns: section.columns.map((rawColumn, columnIndex): ColumnPlan => {
        const key = kvColumnPresentationKey(normalizeCellColumn(rawColumn));
        const declared = key !== undefined ? presentation.get(key) : undefined;
        const label = sectionTitles[sectionIndex]?.[columnIndex] ?? declared?.label ?? key ?? null;
        const source = columnSources[sectionIndex][columnIndex];
        const format =
          source.kind === 'scalar' && source.formatted
            ? (source.format ?? declared?.format)
            : undefined;
        return { label, source, ...(format !== undefined && { format }) };
      }),
    }));
  }, [sections, columnSources, sectionTitles, fromTable, frameRuntime]);

  // Flattened scalar columns, in section order — the index space for the
  // resolved value/color streams below.
  const scalarSources = useMemo(
    () =>
      columnSources.flatMap((columns) =>
        columns.filter((column): column is ScalarColumnSource => column.kind === 'scalar'),
      ),
    [columnSources],
  );

  // `combine` emits once when a refreshed record sets several fields. Without
  // a record there are no streams, which `combine` reads as an empty array.
  const values$ = useMemo(
    (): Observable<unknown[]> =>
      rowScopes
        .combine(
          row === undefined
            ? []
            : scalarSources.map((source, index) => scalarValue$(row, source.value, index)),
        )
        .pipe(abortableShareReplay()),
    [scalarSources, row, rowScopes],
  );

  const colors$ = useMemo(
    (): Observable<(TextColor | undefined)[]> =>
      rowScopes
        .combine(
          row === undefined
            ? []
            : scalarSources.map(({ color }, index) =>
                color === undefined || !isExpression(color)
                  ? of(color as TextColor | undefined)
                  : row.compile<TextColor | undefined>(`color:${index}`, color),
              ),
        )
        .pipe(abortableShareReplay()),
    [scalarSources, row, rowScopes],
  );

  // One expression per scalar column, each in its own child hook scope keyed by
  // position. Keyed on the formats themselves, not the plans, which rebuild
  // with every record. The *streams*, not their current values: `useMemoArray`
  // caches what its callback returned and only re-runs it when the item
  // changes, so an `AsyncValue` snapshot cached here would freeze at the first
  // format.
  const formatInputs = useMemo(
    () =>
      sectionPlans.flatMap((section) =>
        section.columns.flatMap((column) =>
          column.source.kind === 'scalar' ? [column.format] : [],
        ),
      ),
    [sectionPlans],
  );
  const columnFormat$s = useMemoArray(formatInputs, (format) => useExpression$<Format>(format), []);
  const formats$ = useMemo(
    () => (columnFormat$s.length > 0 ? combineLatest(columnFormat$s) : EMPTY_FORMATS$),
    [columnFormat$s],
  );

  const [values, colors, emptyMessage, resolvedFormats] = useAsyncValue([
    useObservable(values$),
    useObservable(colors$),
    useObservable(useVizEmptyMessage$(empty)),
    useObservable(formats$),
  ]);
  // Element-wise deps, so the array keeps its identity while the resolved
  // formats do — `useAsyncValue` returns a fresh one every cycle, which as a
  // dep below would rebuild every section each time.
  const formats = useMemo(() => resolvedFormats, resolvedFormats);
  const emptyElement = vizEmptyElement(empty, emptyMessage, 'No record', isEmpty);

  // Split the resolved layout into plain section metadata plus a flat,
  // column-ordered array of value nodes (see {@link ElementKVInput}).
  const { sections: elementSections, values: valueNodes } = useMemo((): {
    sections: ElementKVSection[];
    values: Record<string, Node>;
  } => {
    if (row === undefined) {
      return { sections: [], values: {} };
    }
    let scalarIndex = 0;
    const outSections: ElementKVSection[] = [];
    const outValues: Node[] = [];
    for (const section of sectionPlans) {
      const columns: ElementKVColumn[] = [];
      for (const column of section.columns) {
        const { source } = column;
        if (source.kind === 'block') {
          columns.push({
            label: column.label,
            empty: false,
            block: true,
            tracks: blockTrackCount(extractWithBlock(source.block)?.type),
          });
          outValues.push(wrapBlockInRow(source.block, row));
          continue;
        }
        const raw = values[scalarIndex];
        const color = colors[scalarIndex];
        const format = formats[scalarIndex];
        scalarIndex += 1;
        const empty = isEmptyValue(raw);
        const text = empty ? EM_DASH : formatValue(raw, format);
        columns.push({ label: column.label, empty, block: false, tracks: 1 });
        outValues.push({ '@element/text': { text, ...(color !== undefined && { color }) } });
      }
      outSections.push({ columns });
    }
    return {
      sections: outSections,
      values: Object.fromEntries(outValues.map((node, index) => [kvValueKey(index), node])),
    };
  }, [sectionPlans, values, colors, formats, row]);

  // A record whose sections all have titles renders as one accordion. A mixed
  // record renders plain sections, where a titled one keeps a static header.
  const { accordion, titles } = useMemo(() => {
    const allTitled = sectionPlans.every((section) => section.title !== undefined);
    const titleStyle = allTitled ? ACCORDION_TITLE_STYLE : SECTION_TITLE_STYLE;
    return {
      accordion: allTitled,
      titles: Object.fromEntries(
        sectionPlans.flatMap((section, index) =>
          section.title === undefined || isEmpty
            ? []
            : [[String(index), textBlockWithDefaults(section.title, titleStyle)]],
        ),
      ),
    };
  }, [sectionPlans, isEmpty]);

  return {
    '@element/kv': {
      sections: elementSections,
      accordion,
      direction: input.direction ?? 'column',
      variant: input.variant ?? 'plain',
      children: {
        values: valueNodes,
        titles,
        ...(emptyElement !== null && { empty: emptyElement }),
      },
    },
  } satisfies ElementKV;
});

/**
 * Bind the record's fields for a block column (the mechanism `@block/table`'s
 * block columns use), so the block resolves against the record.
 */
function wrapBlockInRow(block: Block, row: RowScope): Node {
  return { '@block/context': { extend: row.extend, block } };
}
