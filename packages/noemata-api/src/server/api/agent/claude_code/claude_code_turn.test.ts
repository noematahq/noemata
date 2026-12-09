import { describe, expect, it } from 'vitest';
import { claudeCodeTurnCommand, claudeCodeLineToEvents } from './claude_code_turn.ts';

const assistant = (
  usage: Record<string, number>,
  parent_tool_use_id: string | null = null,
): string =>
  JSON.stringify({
    type: 'assistant',
    parent_tool_use_id,
    message: { content: [{ type: 'text', text: 'hi' }], usage },
  });

describe('claudeCodeLineToEvents', () => {
  it('reports an authentication failure as login_required without its text', () => {
    // The synthetic message Claude Code 2.1.310 writes when an OAuth refresh fails.
    const message = 'Failed to authenticate: OAuth session expired and could not be refreshed';
    const line = JSON.stringify({
      type: 'assistant',
      parent_tool_use_id: null,
      error: 'authentication_failed',
      message: {
        model: '<synthetic>',
        content: [{ type: 'text', text: message }],
        usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    });
    expect(claudeCodeLineToEvents(line)).toEqual([{ login_required: { message } }]);
  });

  it('reports the context tokens of main-loop assistant messages that used tokens', () => {
    const tokens = {
      input_tokens: 2,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 40,
    };
    expect(
      [
        assistant({ input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }),
        assistant(tokens, 'tool-1'),
        assistant(tokens),
      ].map((line) => claudeCodeLineToEvents(line).filter((event) => 'usage' in event)),
    ).toEqual([[], [], [{ usage: { context_tokens: 142 } }]]);
  });

  it('reports the context window of the model that used the most tokens', () => {
    const line = JSON.stringify({
      type: 'result',
      session_id: 's',
      is_error: false,
      total_cost_usd: 0,
      num_turns: 1,
      modelUsage: {
        haiku: {
          inputTokens: 10,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          contextWindow: 200_000,
        },
        fable: {
          inputTokens: 10,
          cacheReadInputTokens: 900,
          cacheCreationInputTokens: 0,
          contextWindow: 1_000_000,
        },
      },
    });
    expect(claudeCodeLineToEvents(line)).toEqual([
      { context_window: { tokens: 1_000_000 } },
      { result: { session_id: 's', is_error: false, total_cost_usd: 0, num_turns: 1 } },
    ]);
  });
});

it.each(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'] as const)(
  'passes Claude permission mode %s to the CLI',
  async (permission_mode) => {
    const command = await claudeCodeTurnCommand(
      {
        provider: 'claude_code',
        projectDir: process.cwd(),
        cwd: process.cwd(),
        config: { executable_path: process.execPath, permission_mode },
      },
      {
        sessionId: 'session',
        sessionDir: '/tmp/session',
        workerFilename: new URL(import.meta.url),
        resume: false,
      },
    );
    expect(
      command.args.slice(
        command.args.indexOf('--permission-mode'),
        command.args.indexOf('--permission-mode') + 2,
      ),
    ).toEqual(['--permission-mode', permission_mode]);
  },
);
