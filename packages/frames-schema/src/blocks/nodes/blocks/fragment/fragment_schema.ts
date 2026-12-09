import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';
import { nodeIdSchema } from '../node_id_schema.ts';

/** A single keyed child — inserts into the parent's record under `key`. */
type FragmentKeyedChild = {
  key: string;
  value: Block;
};

/**
 * Fragment children shapes:
 * - `Block`             — single child
 * - `Block[]`           — array of children
 * - `FragmentKeyedChild` — `{ key, value }` pair
 * - `Record<string, Block>` — record of children
 * - `null`              — no children
 */
type FragmentChildren = Block | Block[] | FragmentKeyedChild | Record<string, Block> | null;

/**
 * A named child — the one form that carries props, taking its child inline
 * (any `@block/` key) or under `block`, like every other `WithBlock` input.
 *
 * `id` registers a stable, view-unique alias onto the fragment's node (see
 * `engine.getNodeById`). Since a fragment adds no chrome, context, or layout of
 * its own, this is how a site names a subtree whose child block carries no `id`
 * prop. A `@block/use` needs no wrapper — it takes its own `id`.
 */
export type FragmentIdentified = WithBlock<{ id: string }, Block>;

/**
 * Progressive input for `@block/fragment`:
 * - `FragmentChildren`   — direct children
 * - `FragmentIdentified` — `{ id }` plus one child, naming the subtree
 *
 * A fragment does not take an expression. `@block/case` selects among blocks
 * written in the file, and `@block/from_block_json` renders blocks that an
 * expression returns.
 */
export type BlockFragmentInput = FragmentChildren | FragmentIdentified;

export type BlockFragment = {
  '@block/fragment': BlockFragmentInput;
};

const keyedChildSchema = ts.exact<FragmentKeyedChild>()(
  blocksDocument.def(
    'FragmentKeyedChild',
    ts.robject(
      {
        key: ts.string(),
        value: ts.lazy(() => blockSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * Record keys are slot names, never expression tags, so
 * `{ "@expr/literal": { "@block/text": … } }` is not a record of children.
 */
const childrenRecordSchema = ts.object(
  {},
  {
    additionalProperties: ts.lazy(() => blockSchema),
    minProperties: 1,
    propertyNames: ts.raw<string>({ type: 'string', not: { pattern: '^@expr/' } }),
  },
);

const fragmentChildrenSchema = ts.exact<FragmentChildren>()(
  blocksDocument.def(
    'FragmentChildren',
    ts.oneOf([
      ts.lazy(() => blockSchema),
      ts.array(ts.lazy(() => blockSchema)),
      keyedChildSchema,
      ts.null(),
      childrenRecordSchema,
    ]),
  ),
);

// Discriminated from the record-of-children form by `id` being a string: a
// record's values are all blocks, so `{ "id": … }` there is never a string.
const fragmentIdentifiedSchema: Schema<FragmentIdentified> = withBlockSchema(
  'FragmentIdentified',
  ts.robject({ id: nodeIdSchema }),
  ts.lazy(() => blockSchema),
);

export const blockFragmentInputSchema = ts.exact<BlockFragmentInput>()(
  blocksDocument.def(
    'BlockFragmentInput',
    ts.oneOf([fragmentIdentifiedSchema, fragmentChildrenSchema]),
  ),
);

export const blockFragmentSchema = ts.exact<BlockFragment>()(
  blocksDocument.def(
    'BlockFragment',
    ts.robject({
      '@block/fragment': blockFragmentInputSchema,
    }),
  ),
);
