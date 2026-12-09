import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { q } from '@noemata/sql/query_node.ts';
import { frameDocumentKind } from './frame_document_kind.ts';
import { MergedDocument } from './merged_document.ts';

/** A data-only frame definition: an empty view. */
const STANDALONE_FRAME_DEFINITION: FrameDefinition = {
  view: { tables: {} },
};

/**
 * Shared backing document for relative references; callers supply standalone
 * identity. No store loads it, so its definition node builds with
 * `q.uncached`, which stores nothing.
 */
export const STANDALONE_DOCUMENT = MergedDocument.fromText(
  frameDocumentKind,
  JSON.stringify(STANDALONE_FRAME_DEFINITION),
  {
    path: '@frames/__standalone__.frame.json',
    cached: q.uncached,
  },
);
