import { ts } from '@noemata/tinyschema';
import type { ExpressibleBoolean } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleBooleanSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type {
  TableHeight,
  TableOutput,
  TableOverflow,
  TableSortOptions,
} from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import {
  TABLE_OUTPUTS,
  tableHeightSchema,
  tableOverflowSchema,
  tableSortOptionsSchema,
} from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressibleRowTriggerSchema, type ExpressibleRowTrigger } from '../../row_trigger.ts';
import { tableColumnSchema, type TableColumn } from '../cell_column.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import { asSchema, type As } from '../with_as.ts';

/**
 * Which workflows the block lists, by the frame their defining file borrows
 * its view from: `frame` — the frame this block renders in; `subtree` — that
 * frame and every frame beneath it on the route tree; `all` — the whole
 * workspace.
 */
export type BlockWorkflowsScope = 'frame' | 'subtree' | 'all';

const blockWorkflowsScopeSchema = ts.exact<BlockWorkflowsScope>()(
  blocksDocument.def('BlockWorkflowsScope', ts.string(['frame', 'subtree', 'all'])),
);

/** Lists configured workflows and joins their run history from `@core/views/workflows`. */
export interface BlockWorkflowsInput extends VizProps {
  /** Defaults to `frame`. */
  scope?: BlockWorkflowsScope;
  columns?: TableColumn[];
  row_trigger?: ExpressibleRowTrigger;
  compact?: ExpressibleBoolean;
  content_height?: TableHeight;
  overflow?: TableOverflow;
  sort?: TableSortOptions;
  empty?: VizEmpty;
  as?: As<TableOutput>;
}

const blockWorkflowsInputSchema = ts.exact<BlockWorkflowsInput>()(
  blocksDocument.def(
    'BlockWorkflowsInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            scope: blockWorkflowsScopeSchema,
            columns: ts.array(tableColumnSchema),
            row_trigger: ts.lazy(() => expressibleRowTriggerSchema),
            compact: expressibleBooleanSchema,
            content_height: tableHeightSchema,
            overflow: tableOverflowSchema,
            sort: tableSortOptionsSchema,
            empty: ts.lazy(() => vizEmptySchema),
            as: asSchema(TABLE_OUTPUTS),
          },
          {},
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockWorkflows = {
  '@block/workflows': BlockWorkflowsInput;
};

export const blockWorkflowsSchema = ts.exact<BlockWorkflows>()(
  blocksDocument.def(
    'BlockWorkflows',
    ts.robject({
      '@block/workflows': blockWorkflowsInputSchema,
    }),
  ),
);
