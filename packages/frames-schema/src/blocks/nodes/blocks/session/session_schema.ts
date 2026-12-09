import { ts } from '@noemata/tinyschema';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleDataTableSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * `@block/session` renders an agent conversation thread from a table whose
 * rows are flattened content blocks. Each optional field below names the
 * source column for a `SessionBlock` field; omitting it defaults to the
 * field's own name (identity mapping). The frame is expected to shape the
 * data — e.g. `@expr/json_parse` + `@expr/unnest` over `message.content[]` —
 * so each row is a single content block.
 */
export interface BlockSessionInput {
  from: ExpressibleDataTable;
  SessionId?: string;
  MessageUuid?: string;
  RequestId?: string;
  ParentMessageUuid?: string;
  Timestamp?: string;
  Index?: string;
  SessionRole?: string;
  Type?: string;
  Content?: string;
  StopReason?: string;
  Duration?: string;
  ReplyInputTokens?: string;
  ReplyOutputTokens?: string;
  ReplyCacheTokens?: string;
}

const blockSessionInputSchema = ts.exact<BlockSessionInput>()(
  blocksDocument.def(
    'BlockSessionInput',
    ts.object(
      {
        from: expressibleDataTableSchema,
        SessionId: ts.string(),
        MessageUuid: ts.string(),
        RequestId: ts.string(),
        ParentMessageUuid: ts.string(),
        Timestamp: ts.string(),
        Index: ts.string(),
        SessionRole: ts.string(),
        Type: ts.string(),
        Content: ts.string(),
        StopReason: ts.string(),
        Duration: ts.string(),
        ReplyInputTokens: ts.string(),
        ReplyOutputTokens: ts.string(),
        ReplyCacheTokens: ts.string(),
      },
      { required: ['from'], additionalProperties: false },
    ),
  ),
);

export type BlockSession = {
  '@block/session': BlockSessionInput;
};

export const blockSessionSchema = ts.exact<BlockSession>()(
  blocksDocument.def(
    'BlockSession',
    ts.robject({
      '@block/session': blockSessionInputSchema,
    }),
  ),
);
