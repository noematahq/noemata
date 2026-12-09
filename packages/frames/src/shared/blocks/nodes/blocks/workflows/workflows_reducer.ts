import type { TableColumn } from '@noemata/frames-schema/blocks/nodes/blocks/cell_column.ts';
import type { BlockFrame } from '@noemata/frames-schema/blocks/nodes/blocks/frame/frame_schema.ts';
import type {
  BlockTableInput,
  TableDefer,
} from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import type {
  BlockWorkflowsInput,
  BlockWorkflowsScope,
} from '@noemata/frames-schema/blocks/nodes/blocks/workflows/workflows_schema.ts';
import type { CatalogFilterInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import { WORKFLOW_CATALOG } from '../../../../catalog/workflow_catalog.ts';
import { useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';
import { useCatalogTable$ } from '../../expressions/catalog/use_workspace_catalog.ts';
import { WORKFLOW_REF_COLUMN, WORKFLOW_RUN_COLUMNS } from './workflows_rows.ts';

/** The view frame the run columns are queried against — shipped by the core pack. */
const WORKFLOW_RUNS_FRAME_ID = '@core/views/workflows';

/** The run history, one aggregate row per workflow, joined onto the rows by ref. */
const RUN_HISTORY: TableDefer = {
  from: {
    '@expr/query': {
      from: 'workflow_runs',
      select: [...WORKFLOW_RUN_COLUMNS],
      group_by: 'WorkflowRef',
    },
  },
  on: { [WORKFLOW_REF_COLUMN]: 'WorkflowRef' },
};

const RUN_COLUMNS: TableColumn[] = [
  { title: 'Last run', value: 'LastRunAt', format: 'relative' },
  { title: 'Outcome', value: 'LastOutcome' },
  { title: 'Runs', value: 'RunCount', format: 'number' },
  { title: 'Failures', value: 'FailureCount', format: 'number' },
  {
    title: 'Duration',
    value: 'LastRunDurationMs',
    format: { duration: { input: 'milliseconds' } },
  },
];

/** The default columns: the definition, then its run history; `all` adds the owning frame. */
function defaultWorkflowColumns(scope: BlockWorkflowsScope): TableColumn[] {
  return [
    { title: 'Workflow', value: 'Title' },
    ...(scope === 'all' ? [{ title: 'Frame', value: 'FrameId' }] : []),
    { title: 'Kind', value: 'Kind' },
    { title: 'Schedule', value: 'Schedule' },
    { title: 'Enabled', value: 'Enabled' },
    ...RUN_COLUMNS,
  ];
}

/** The catalog filter of each block scope. */
const SCOPE_FILTERS: Record<BlockWorkflowsScope, CatalogFilterInput> = {
  frame: { owner: 'self' },
  subtree: { owner: 'subtree' },
  all: {},
};

/**
 * Reducer for `@block/workflows`. Lists the workflows in scope for the route
 * this block renders on, as `@expr/from_workflows` does, and delegates to a
 * `@block/table` whose rows are those definitions and whose run columns are a
 * deferred query over `workflow_runs`, joined on the ref. The table renders
 * inside a `@block/frame` on {@link WORKFLOW_RUNS_FRAME_ID}, so the query
 * resolves whatever view the host frame declares.
 */
/** The block lists definitions and runs; it never plans a publication. */
const NO_PLAN = { plan: false };

export default createBlockToBlockReducer<BlockWorkflowsInput, BlockFrame>((input) => {
  const scope = input.scope ?? 'frame';
  const table = useAsyncValue(
    useObservable(
      useCatalogTable$(WORKFLOW_CATALOG, SCOPE_FILTERS[scope], useFrameRuntime(), NO_PLAN),
    ),
  );

  // Keyed on `input` itself: a rest object would be fresh every cycle and
  // hand the table a new `from` each time, recompiling its queries.
  return useMemo(() => {
    const { scope: _scope, columns, ...tableProps } = input;
    const tableInput: BlockTableInput = {
      ...tableProps,
      from: { '@expr/literal': table },
      defer: { runs: RUN_HISTORY },
      columns: columns ?? defaultWorkflowColumns(scope),
    };
    return {
      '@block/frame': { route: WORKFLOW_RUNS_FRAME_ID, block: { '@block/table': tableInput } },
    };
  }, [table, input, scope]);
});
