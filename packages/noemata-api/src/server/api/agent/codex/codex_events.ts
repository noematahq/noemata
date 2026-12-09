import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { numberField } from '../number_field.ts';

/** Converts complete Codex items; tool starts precede command activity in the output file. */
export function codexItemEvents(value: unknown, phase: 'started' | 'completed'): AgentEvent[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('type' in value) ||
    !('id' in value) ||
    typeof value.id !== 'string'
  ) {
    return [];
  }
  const item = value as Record<string, unknown> & { id: string };
  if (item.type === 'userMessage') {
    return [];
  }
  if (item.type === 'agentMessage' || item.type === 'plan') {
    return phase === 'completed' && typeof item.text === 'string'
      ? [{ text: { text: item.text } }]
      : [];
  }
  if (item.type === 'reasoning') {
    return phase === 'completed' && Array.isArray(item.summary)
      ? [
          {
            thinking: {
              text: item.summary
                .filter((part): part is string => typeof part === 'string')
                .join('\n'),
            },
          },
        ]
      : [];
  }
  if (typeof item.type !== 'string') {
    return [];
  }
  if (phase === 'started') {
    return [{ tool_use: { id: item.id, name: item.type, input: item } }];
  }
  return [
    {
      tool_result: {
        tool_use_id: item.id,
        is_error:
          item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0),
        text:
          typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : JSON.stringify(item),
      },
    },
  ];
}

/**
 * Converts a `thread/tokenUsage/updated` notification to usage and context
 * window events. The context holds the last call's total tokens less its
 * reasoning tokens.
 */
export function codexUsageEvents(params: Record<string, unknown>): AgentEvent[] {
  const usage = params.tokenUsage;
  if (!isPlainObject(usage)) {
    return [];
  }
  const { last, modelContextWindow } = usage;
  return [
    {
      usage: {
        context_tokens:
          numberField(last, 'totalTokens') - numberField(last, 'reasoningOutputTokens'),
      },
    },
    ...(typeof modelContextWindow === 'number'
      ? [{ context_window: { tokens: modelContextWindow } }]
      : []),
  ];
}
