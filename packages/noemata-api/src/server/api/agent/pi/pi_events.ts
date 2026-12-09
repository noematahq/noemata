import type { TextContent, ImageContent } from '@earendil-works/pi-ai';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';

/** Converts Pi streaming output and completed tool calls into panel events. */
export function piSessionEvents(event: AgentSessionEvent): AgentEvent[] {
  if (event.type === 'message_update') {
    const update = event.assistantMessageEvent;
    if (update.type === 'text_delta') {
      return [{ text: { text: update.delta } }];
    }
    if (update.type === 'thinking_delta') {
      return [{ thinking: { text: update.delta } }];
    }
  }
  if (event.type === 'tool_execution_start') {
    return [{ tool_use: { id: event.toolCallId, name: event.toolName, input: event.args } }];
  }
  if (event.type === 'tool_execution_end') {
    const result: { content: (TextContent | ImageContent)[] } = event.result;
    return [
      {
        tool_result: {
          tool_use_id: event.toolCallId,
          is_error: event.isError,
          text: result.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n'),
        },
      },
    ];
  }
  return [];
}
