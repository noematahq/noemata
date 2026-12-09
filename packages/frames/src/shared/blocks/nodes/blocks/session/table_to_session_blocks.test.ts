import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { BlockSessionInput } from '@noemata/frames-schema/blocks/nodes/blocks/session/session_schema.ts';
import type { SessionBlock } from './session_types.ts';
import { tableToSessionBlocks } from './table_to_session_blocks.ts';

/** Plain, comparable view of a SessionBlock (Date → ISO) for self-documenting diffs. */
function serialize(blocks: SessionBlock[]) {
  return blocks.map((b) => ({
    ...b,
    timestamp: b.timestamp.toISOString(),
  }));
}

describe('tableToSessionBlocks', () => {
  test('maps identity columns, falls back Type→content.type and Index→row order', () => {
    const table = Table.fromArrays(
      {
        SessionId: ['s1', 's1'],
        MessageUuid: ['m1', 'm2'],
        RequestId: ['r1', ''],
        ParentMessageUuid: ['', 'm1'],
        Timestamp: [new Date('2026-06-15T16:00:00.000Z'), new Date('2026-06-15T16:00:01.000Z')],
        SessionRole: ['assistant', 'user'],
        ReplyOutputTokens: [42, null],
        // No `Type` column → inferred from content.type. No `Index` → row order.
        Content: [
          { type: 'text', text: 'hi' },
          { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
        ],
      },
      { columnMeta: { Content: { codec: 'json' } } },
    );

    expect(serialize(tableToSessionBlocks(table, { from: 'otel_logs' }))).toEqual([
      {
        sessionId: 's1',
        messageUuid: 'm1',
        requestId: 'r1',
        parentMessageUuid: null,
        timestamp: '2026-06-15T16:00:00.000Z',
        index: 0,
        role: 'assistant',
        type: 'text',
        content: { type: 'text', text: 'hi' },
        stopReason: undefined,
        duration: undefined,
        replyInputTokens: undefined,
        replyOutputTokens: 42,
        replyCacheTokens: undefined,
      },
      {
        sessionId: 's1',
        messageUuid: 'm2',
        requestId: undefined,
        parentMessageUuid: 'm1',
        timestamp: '2026-06-15T16:00:01.000Z',
        index: 1,
        role: 'user',
        type: 'tool_result',
        content: { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
        stopReason: undefined,
        duration: undefined,
        replyInputTokens: undefined,
        replyOutputTokens: undefined,
        replyCacheTokens: undefined,
      },
    ]);
  });

  test('honours column-name overrides', () => {
    const table = Table.fromArrays(
      {
        sid: ['s9'],
        msg: ['m9'],
        kind: ['thinking'],
        payload: ['the plan'],
        Timestamp: [new Date('2026-06-15T16:00:00.000Z')],
      },
      { columnMeta: {} },
    );

    const input: BlockSessionInput = {
      from: 'otel_logs',
      SessionId: 'sid',
      MessageUuid: 'msg',
      Type: 'kind',
      Content: 'payload',
    };

    const [block] = tableToSessionBlocks(table, input);
    expect(block.sessionId).toBe('s9');
    expect(block.messageUuid).toBe('m9');
    expect(block.type).toBe('thinking');
    expect(block.content).toBe('the plan');
  });
});
