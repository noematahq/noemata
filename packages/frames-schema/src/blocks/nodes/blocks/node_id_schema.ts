import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { NODE_ID_PATTERN } from '../../../schema_documents.ts';

/**
 * Schema for a declared node id (see {@link NODE_ID_PATTERN}). Spread as a
 * top-level `id` field into the blocks that opt into an addressable node id —
 * `@block/context`, `@block/panel`, and every visualization block — so the
 * runtime can address the node and inspect its state by that id.
 *
 * A leaf module (only `ts` + the pattern) so any block schema can import it
 * without adding an initialization-cycle edge.
 */
export const nodeIdSchema: Definition<string> = ts.def(
  'NodeId',
  ts.string({ pattern: NODE_ID_PATTERN.source }),
);
