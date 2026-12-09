import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';

const detectors = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/codex/frames/detectors.workflows.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  workflows: {
    mcp_server_unused: {
      execute: {
        threshold: { from: { '@expr/query': { sql: string } } };
      };
    };
  };
};

it.for([true, false])(
  'requires observed call coverage (%s) before classifying configured servers',
  async (covered, { onTestFinished }) => {
    const client = createTestClient();
    const lifetime = new AbortController();
    onTestFinished(async () => {
      lifetime.abort();
      await client.close();
    });
    const sql = detectors.workflows.mcp_server_unused.execute.threshold.from['@expr/query'].sql;
    const result = await client.query({
      query: `WITH native_events AS (
      SELECT SessionId, McpServers, EventName, CalledServer AS McpServerName
      FROM values('SessionId String, McpServers String, EventName String, CalledServer String',
        ('covered', 'used-native, used-transcript, unused, used-elsewhere, , unused', 'codex.conversation_starts', ''),
        ('covered', '', 'codex.tool_result', 'used-native'),
        ('elsewhere', '', 'codex.tool_result', 'used-elsewhere'),
        ('uncovered', '', 'codex.mcp_startup', 'unknown'),
        ('uncovered', 'unknown', 'codex.conversation_starts', ''),
        ('covered', 'wrong-event', 'codex.other', ''),
        ('', 'unknown-thread', 'codex.conversation_starts', '')
      ) WHERE CalledServer = '' OR ${covered ? 1 : 0}
    ), mcp_item_calls AS (
      SELECT 'covered' AS SessionId, 'used-transcript' AS McpServerName WHERE ${covered ? 1 : 0}
    ), toUInt32(countIf(EventName = 'codex.tool_result')) AS EventToolCallCount,
    toUInt32(countIf(EventName = 'codex.conversation_starts')) AS ConversationStartCount,
    toUInt32(count()) AS McpItemCallCount
    SELECT * FROM (${sql}) ORDER BY Server`,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await result.json()).toEqual(
      covered
        ? [
            { Server: 'unused', ConfiguredThreadCount: 1, ToolCallCount: 0 },
            { Server: 'used-elsewhere', ConfiguredThreadCount: 1, ToolCallCount: 1 },
            { Server: 'used-native', ConfiguredThreadCount: 1, ToolCallCount: 1 },
            { Server: 'used-transcript', ConfiguredThreadCount: 1, ToolCallCount: 1 },
          ]
        : [],
    );
  },
);
