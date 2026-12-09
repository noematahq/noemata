import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentFileChangesEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { insertAgentFileChangeEvents } from './agent_file_change_events.ts';

describe('insertAgentFileChangeEvents', () => {
  it('places file changes after the last event of their turn', () => {
    const user = (...ids: string[]): AgentEvent => ({
      user: { prompts: ids.map((id) => ({ message_id: id, text: id })) },
    });
    const text = (value: string): AgentEvent => ({ text: { text: value } });
    const changes = (turn: number): AgentFileChangesEvent => ({
      file_changes: { turn, files: [{ path: 'page.md', kind: 'modified' }] },
    });

    expect(
      insertAgentFileChangeEvents(
        // Turn `b` answers prompts `b` and `b2`.
        [user('a'), text('one'), user('b', 'b2'), text('two'), user('c'), text('three')],
        [
          { message_id: 'a', event: changes(1) },
          { message_id: 'b', event: changes(2) },
          { message_id: 'c', event: changes(3) },
          { message_id: 'missing', event: changes(4) },
        ],
      ),
    ).toEqual([
      user('a'),
      text('one'),
      changes(1),
      user('b', 'b2'),
      text('two'),
      changes(2),
      user('c'),
      text('three'),
      changes(3),
    ]);
  });
});
