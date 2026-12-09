import { ts } from '@noemata/tinyschema';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleDataTableSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import type { BlockTextInput } from '../text/text_schema.ts';
import { blockTextInputSchema } from '../text/text_schema.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { kvColumnSchema, type KVColumn } from '../cell_column.ts';

/**
 * A group of columns rendered under an optional header. An untitled section is
 * an ungrouped run of columns.
 */
export interface KVSection {
  /**
   * Section header: the input of `@block/text`. Omit for an ungrouped run of
   * columns.
   */
  title?: BlockTextInput;
  columns: KVColumn[];
}

const kvSectionSchema = ts.exact<KVSection>()(
  blocksDocument.def(
    'KVSection',
    ts.object(
      { title: blockTextInputSchema, columns: ts.array(kvColumnSchema) },
      { required: ['columns'], additionalProperties: false },
    ),
  ),
);

/**
 * Layout direction of a section's label/value pairs. `column` (the default)
 * places one pair per ruled line, with the value aligned right. `row` lays the
 * pairs out horizontally with vertical separators — the header-strip look —
 * and wraps between complete pairs when needed. Pair text stays on one line
 * and long values truncate.
 */
export type KVDirection = 'column' | 'row';

const kvDirectionSchema = ts.exact<KVDirection>()(
  blocksDocument.def('KVDirection', ts.string(['column', 'row'])),
);

/** Surface treatment of the complete record. */
export type KVVariant = 'plain' | 'outline';

const kvVariantSchema = ts.exact<KVVariant>()(
  blocksDocument.def('KVVariant', ts.string(['plain', 'outline'])),
);

/** Props shared by the flat and grouped input variants. */
interface KVCommon extends VizProps {
  /**
   * Single-row source, resolved with a `LIMIT 1` and its first row bound for
   * value/template/block resolution — the record shown. Like `@block/table`'s
   * `from`, it may be a table reference, a `{ sql }` fragment, a structured
   * query, or an expression; an empty result renders the empty state.
   */
  from: ExpressibleDataTable;
  /**
   * Authored empty state — a one-line reason (and optional CTA block) shown
   * when `from` resolves to no row. See {@link VizEmpty}.
   */
  empty?: VizEmpty;
  /** Pair layout. Defaults to `column`. See {@link KVDirection}. */
  direction?: KVDirection;
  /** Record surface. `outline` adds a square border and internal padding. */
  variant?: KVVariant;
}

const kvCommonSchema = blocksDocument.def(
  'KVCommon',
  ts.allOf([
    vizPropsSchema,
    ts.object(
      {
        from: expressibleDataTableSchema,
        empty: ts.lazy(() => vizEmptySchema),
        direction: kvDirectionSchema,
        variant: kvVariantSchema,
      },
      { required: ['from'] },
    ),
  ]),
);

/**
 * Input for `@block/kv` — a grouped label/value record viewer. Columns are
 * authored flat (one ungrouped run) or grouped into titled `sections`; the two
 * forms are mutually exclusive. `from` is always required — the block owns its
 * query, like `@block/table`.
 */
export type BlockKVInput =
  (KVCommon & { columns: KVColumn[] }) | (KVCommon & { sections: KVSection[] });

const blockKVColumnsInputSchema = ts.exact<KVCommon & { columns: KVColumn[] }>()(
  blocksDocument.def(
    'BlockKVColumnsInput',
    ts.allOf([kvCommonSchema, ts.robject({ columns: ts.array(kvColumnSchema) })], {
      unevaluatedProperties: false,
    }),
  ),
);

const blockKVSectionsInputSchema = ts.exact<KVCommon & { sections: KVSection[] }>()(
  blocksDocument.def(
    'BlockKVSectionsInput',
    ts.allOf([kvCommonSchema, ts.robject({ sections: ts.array(kvSectionSchema) })], {
      unevaluatedProperties: false,
    }),
  ),
);

const blockKVInputSchema = ts.exact<BlockKVInput>()(
  blocksDocument.def(
    'BlockKVInput',
    ts.oneOf([blockKVColumnsInputSchema, blockKVSectionsInputSchema]),
  ),
);

export type BlockKV = {
  '@block/kv': BlockKVInput;
};

export const blockKVSchema = ts.exact<BlockKV>()(
  blocksDocument.def(
    'BlockKV',
    ts.robject({
      '@block/kv': blockKVInputSchema,
    }),
  ),
);

/** Normalize either input form into the grouped `sections` shape. */
export function kvSections(input: BlockKVInput): KVSection[] {
  return 'sections' in input ? input.sections : [{ columns: input.columns }];
}
