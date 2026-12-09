import { ts } from '@noemata/tinyschema';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';

/**
 * Standalone JSON Schema for a single `@block/*` definition, fed to the Monaco
 * source editor inside each notebook cell so authoring gets the same
 * schema-driven completion, validation, and hovers as the frame definition
 * editor. Built once — the block union is static.
 */
export const NOTEBOOK_BLOCK_SCHEMA = ts.standalone(
  ts.lazy(() => blockSchema),
  { draft: 'draft/2019-09' },
);
