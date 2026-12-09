import { describe, expect, test } from 'vitest';
import type { SessionBlock } from '@noemata/frames/shared/blocks/nodes/blocks/session/session_types.ts';
import {
  buildSession,
  countLabel,
  flattenSession,
  groupSessionItems,
  type SessionItem,
  type SessionTree,
} from './build_session.ts';

/** Build a SessionBlock with sensible defaults for terse fixtures. */
function block(partial: Partial<SessionBlock> & Pick<SessionBlock, 'type'>): SessionBlock {
  return {
    sessionId: 's1',
    messageUuid: 'm1',
    parentMessageUuid: null,
    timestamp: new Date('2026-06-15T16:00:00Z'),
    index: 0,
    role: 'assistant',
    content: undefined,
    ...partial,
  };
}

/**
 * Collapse the selected path to a serializable shape for self-documenting
 * assertions. `selections` picks a version at a fork (keyed by parent turn id);
 * a turn that is one of several versions shows a `version` "n/N" marker.
 */
function serialize(tree: SessionTree, selections?: Record<string, number>) {
  return flattenSession(tree, selections).map((visible) => ({
    role: visible.turn.role,
    ...(visible.branch ? { version: `${visible.branch.index + 1}/${visible.branch.count}` } : {}),
    tokens: visible.turn.tokens,
    items: visible.turn.items.map((item) =>
      item.kind === 'tool'
        ? { kind: item.kind, name: item.name, summary: item.summary, result: item.result }
        : item.kind === 'image'
          ? { kind: item.kind, media: item.image.mediaType }
          : { kind: item.kind, text: item.text },
    ),
  }));
}

describe('buildSession', () => {
  test('pairs a raw Claude tool_use with its tool_result across messages', () => {
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'a1',
        index: 0,
        timestamp: new Date('2026-06-15T16:00:00Z'),
        type: 'tool_use',
        content: { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
      }),
      block({
        messageUuid: 'u1',
        role: 'user',
        index: 0,
        timestamp: new Date('2026-06-15T16:00:01Z'),
        type: 'tool_result',
        content: { type: 'tool_result', tool_use_id: 't1', content: 'PASS', is_error: false },
      }),
    ];

    expect(serialize(buildSession(blocks))).toEqual([
      {
        role: 'assistant',
        tokens: undefined,
        items: [
          {
            kind: 'tool',
            name: 'Bash',
            summary: '{"command":"npm test"}',
            result: { isError: false, text: 'PASS' },
          },
        ],
      },
    ]);
  });

  test('reads raw Claude text/thinking field names and drops empty reasoning', () => {
    const blocks: SessionBlock[] = [
      block({ index: 0, type: 'thinking', content: { type: 'thinking', thinking: '' } }),
      block({ index: 1, type: 'text', content: { type: 'text', text: 'Hello' } }),
    ];

    expect(serialize(buildSession(blocks))).toEqual([
      { role: 'assistant', tokens: undefined, items: [{ kind: 'text', text: 'Hello' }] },
    ]);
  });

  test('surfaces a tool error and the query-provided per-reply usage', () => {
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'a1',
        type: 'tool_use',
        replyInputTokens: 1620,
        replyOutputTokens: 312,
        replyCacheTokens: 8192,
        content: { id: 't9', name: 'Bash', input: { command: 'rm -rf /' } },
      }),
      block({
        messageUuid: 'u1',
        role: 'user',
        type: 'tool_result',
        content: { tool_use_id: 't9', is_error: true, content: 'rejected by user' },
      }),
    ];

    const [turn] = serialize(buildSession(blocks));
    expect(turn.tokens).toEqual({ input: 1620, output: 312, cacheRead: 8192 });
    expect(turn.items[0]).toEqual({
      kind: 'tool',
      name: 'Bash',
      summary: '{"command":"rm -rf /"}',
      result: { isError: true, text: 'rejected by user' },
    });
  });

  test('merges a split response (blocks sharing requestId) into one turn', () => {
    // Claude Code splits one response into per-content-block rows sharing a
    // requestId; the query broadcasts the reply usage identically onto each.
    const reply = { replyOutputTokens: 554 };
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'b1',
        requestId: 'req_1',
        index: 0,
        type: 'thinking',
        ...reply,
        content: { type: 'thinking', thinking: 'Let me think' },
      }),
      block({
        messageUuid: 'b2',
        requestId: 'req_1',
        index: 1,
        type: 'text',
        ...reply,
        content: { type: 'text', text: 'Here is the plan' },
      }),
      block({
        messageUuid: 'b3',
        requestId: 'req_1',
        index: 2,
        type: 'tool_use',
        ...reply,
        content: { id: 't1', name: 'Bash', input: { command: 'ls' } },
      }),
    ];

    const turns = flattenSession(buildSession(blocks));
    expect(turns).toHaveLength(1);
    expect(turns[0].turn.tokens).toEqual({ input: undefined, output: 554, cacheRead: undefined });
    expect(turns[0].foot?.tokens).toEqual({ input: undefined, output: 554, cacheRead: undefined });
    expect(turns[0].turn.items.map((i) => i.kind)).toEqual(['thinking', 'text', 'tool']);
  });

  test('orders messages by timestamp and hides result-only user turns', () => {
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'u0',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:00Z'),
        type: 'text',
        content: { content: 'fix it' },
      }),
      block({
        messageUuid: 'a1',
        role: 'assistant',
        timestamp: new Date('2026-06-15T16:00:05Z'),
        type: 'tool_use',
        content: { id: 't1', name: 'Read', input: { file_path: 'a.ts' } },
      }),
      block({
        messageUuid: 'u1',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:06Z'),
        type: 'tool_result',
        content: { tool_use_id: 't1', content: 'ok' },
      }),
    ];

    const roles = serialize(buildSession(blocks)).map((turn) => turn.role);
    expect(roles).toEqual(['user', 'assistant']);
  });

  test('splices a result-only turn out and re-parents its children', () => {
    // a1 → r1 (tool result, folds to nothing) → a2. Dropping r1 must not orphan
    // a2 into a second root; it re-parents onto a1 so the chain stays linear.
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'u0',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:00Z'),
        type: 'text',
        content: { content: 'go' },
      }),
      block({
        messageUuid: 'a1',
        parentMessageUuid: 'u0',
        timestamp: new Date('2026-06-15T16:00:01Z'),
        type: 'tool_use',
        content: { id: 't1', name: 'Bash', input: { command: 'ls' } },
      }),
      block({
        messageUuid: 'r1',
        parentMessageUuid: 'a1',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:02Z'),
        type: 'tool_result',
        content: { tool_use_id: 't1', content: 'ok' },
      }),
      block({
        messageUuid: 'a2',
        parentMessageUuid: 'r1',
        timestamp: new Date('2026-06-15T16:00:03Z'),
        type: 'text',
        content: { content: 'done' },
      }),
    ];

    expect(serialize(buildSession(blocks)).map((turn) => turn.role)).toEqual([
      'user',
      'assistant',
      'assistant',
    ]);
  });

  test('forks a retried message into versions, newest by default, switching the subtree', () => {
    // One user prompt, three assistant retries off it. Only the newest carries a
    // follow-up, so switching versions must re-render the subtree below the fork.
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'p1',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:00Z'),
        type: 'text',
        content: { content: 'do X' },
      }),
      block({
        messageUuid: 'a1',
        parentMessageUuid: 'p1',
        timestamp: new Date('2026-06-15T16:00:10Z'),
        type: 'text',
        content: { content: 'attempt 1' },
      }),
      block({
        messageUuid: 'a2',
        parentMessageUuid: 'p1',
        timestamp: new Date('2026-06-15T16:00:20Z'),
        type: 'text',
        content: { content: 'attempt 2' },
      }),
      block({
        messageUuid: 'a3',
        parentMessageUuid: 'p1',
        timestamp: new Date('2026-06-15T16:00:30Z'),
        type: 'text',
        content: { content: 'attempt 3' },
      }),
      block({
        messageUuid: 'f1',
        parentMessageUuid: 'a1',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:11Z'),
        type: 'text',
        content: { content: 'on attempt 1' },
      }),
      block({
        messageUuid: 'f3',
        parentMessageUuid: 'a3',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:31Z'),
        type: 'text',
        content: { content: 'on attempt 3' },
      }),
    ];

    const tree = buildSession(blocks);

    // Default: the newest retry (3/3) and its follow-up.
    expect(serialize(tree)).toEqual([
      { role: 'user', tokens: undefined, items: [{ kind: 'text', text: 'do X' }] },
      {
        role: 'assistant',
        version: '3/3',
        tokens: undefined,
        items: [{ kind: 'text', text: 'attempt 3' }],
      },
      { role: 'user', tokens: undefined, items: [{ kind: 'text', text: 'on attempt 3' }] },
    ]);

    // Cycling to the oldest version re-roots the subtree onto attempt 1.
    expect(serialize(tree, { p1: 0 })).toEqual([
      { role: 'user', tokens: undefined, items: [{ kind: 'text', text: 'do X' }] },
      {
        role: 'assistant',
        version: '1/3',
        tokens: undefined,
        items: [{ kind: 'text', text: 'attempt 1' }],
      },
      { role: 'user', tokens: undefined, items: [{ kind: 'text', text: 'on attempt 1' }] },
    ]);

    // The middle version is a leaf — its path ends at the fork.
    expect(serialize(tree, { p1: 1 }).map((turn) => turn.items)).toEqual([
      [{ kind: 'text', text: 'do X' }],
      [{ kind: 'text', text: 'attempt 2' }],
    ]);
  });

  test('ranks sibling versions by freshest descendant, not their own timestamp', () => {
    // Mirrors a real transcript: the live branch forks earlier but keeps going,
    // while a later-timestamped sidechain is a dead-end leaf. The live branch
    // (freshest descendant) must win the default, not the newer leaf.
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'root',
        timestamp: new Date('2026-06-15T16:00:00Z'),
        type: 'text',
        content: { content: 'forking turn' },
      }),
      block({
        messageUuid: 'live',
        parentMessageUuid: 'root',
        timestamp: new Date('2026-06-15T16:00:01Z'),
        type: 'text',
        content: { content: 'live continuation' },
      }),
      block({
        messageUuid: 'side',
        parentMessageUuid: 'root',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:02Z'),
        type: 'text',
        content: { content: 'background sidechain' },
      }),
      block({
        messageUuid: 'deep',
        parentMessageUuid: 'live',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:05Z'),
        type: 'text',
        content: { content: 'deep follow-up' },
      }),
    ];

    expect(serialize(buildSession(blocks)).map((turn) => turn.items)).toEqual([
      [{ kind: 'text', text: 'forking turn' }],
      [{ kind: 'text', text: 'live continuation' }],
      [{ kind: 'text', text: 'deep follow-up' }],
    ]);
  });

  test('collapses a consecutive assistant run into one foot with the query per-reply usage', () => {
    // One reply = several API requests (one per tool round-trip), each its own
    // turn linked through the hidden tool-result user turns. The query broadcasts
    // one per-reply usage onto every assistant block (and onto the boundary user
    // row, whose foot must ignore it). The foot shows once, on the run's last
    // turn, dated from it — the renderer does not re-derive or sum.
    const reply = { replyInputTokens: 30, replyOutputTokens: 300, replyCacheTokens: 3000 };
    const blocks: SessionBlock[] = [
      block({
        messageUuid: 'u0',
        role: 'user',
        timestamp: new Date('2026-06-15T16:00:00Z'),
        type: 'text',
        ...reply,
        content: { content: 'do the thing' },
      }),
      block({
        messageUuid: 'a1',
        requestId: 'req_1',
        parentMessageUuid: 'u0',
        timestamp: new Date('2026-06-15T16:00:01Z'),
        type: 'tool_use',
        ...reply,
        content: { id: 't1', name: 'Bash', input: { command: 'ls' } },
      }),
      block({
        messageUuid: 'ur1',
        role: 'user',
        parentMessageUuid: 'a1',
        timestamp: new Date('2026-06-15T16:00:02Z'),
        type: 'tool_result',
        content: { tool_use_id: 't1', content: 'ok' },
      }),
      block({
        messageUuid: 'a2',
        requestId: 'req_2',
        parentMessageUuid: 'ur1',
        timestamp: new Date('2026-06-15T16:00:03Z'),
        type: 'tool_use',
        ...reply,
        content: { id: 't2', name: 'Read', input: { file_path: 'a.ts' } },
      }),
      block({
        messageUuid: 'ur2',
        role: 'user',
        parentMessageUuid: 'a2',
        timestamp: new Date('2026-06-15T16:00:04Z'),
        type: 'tool_result',
        content: { tool_use_id: 't2', content: 'contents' },
      }),
      block({
        messageUuid: 'a3',
        requestId: 'req_3',
        parentMessageUuid: 'ur2',
        timestamp: new Date('2026-06-15T16:00:05Z'),
        type: 'text',
        ...reply,
        content: { text: 'all done' },
      }),
    ];

    const path = flattenSession(buildSession(blocks));
    expect(path.map((v) => v.turn.role)).toEqual(['user', 'assistant', 'assistant', 'assistant']);

    // The foot lands only on the user turn and the last assistant request.
    expect(path.filter((v) => v.foot).map((v) => v.turn.id)).toEqual(['u0', 'req_3']);
    expect(path[1].foot).toBeUndefined();
    expect(path[2].foot).toBeUndefined();

    // The user turn keeps a foot but no usage (its reply id is the assistant's).
    expect(path[0].foot?.tokens).toBeUndefined();

    // The assistant run shows the query's per-reply usage, dated from the last
    // request — not re-derived or summed by the renderer.
    expect(path[3].foot?.tokens).toEqual({ input: 30, output: 300, cacheRead: 3000 });
    expect(path[3].foot?.timestamp).toEqual(new Date('2026-06-15T16:00:05Z'));
  });
});

describe('groupSessionItems', () => {
  type Command = { kind: 'command'; name: string };
  type Item = SessionItem<Command>;
  const text = (t: string): Item => ({ kind: 'text', text: t });
  const think = (t: string): Item => ({ kind: 'thinking', text: t });
  const tool = (name: string): Item => ({
    kind: 'tool',
    name,
    summary: name,
    input: {},
  });
  const command = (name: string): Item => ({ kind: 'command', name });

  /** Each entry as `text:…` / `tool:…` / `think:…` / `command:…` / a grouped `group(a, b)`. */
  function serializeGroups(items: Item[], stepKinds: ReadonlySet<string> = new Set()): string[] {
    const label = (item: Item) => {
      switch (item.kind) {
        case 'tool':
        case 'command':
          return `${item.kind}:${item.name}`;
        case 'thinking':
          return `think:${item.text}`;
        case 'text':
          return `text:${item.text}`;
        default:
          return item.kind;
      }
    };
    return groupSessionItems(items, stepKinds).map((entry) =>
      entry.kind === 'step_group'
        ? `group(${entry.steps.map(label).join(', ')})`
        : label(entry.item),
    );
  }

  test('folds a host item into the run when its kind is a step kind', () => {
    expect(
      serializeGroups([tool('bash'), command('validate'), tool('read')], new Set(['command'])),
    ).toEqual(['group(tool:bash, command:validate, tool:read)']);
  });

  test('leaves a host item outside the run when its kind is not a step kind', () => {
    expect(serializeGroups([tool('bash'), command('validate'), tool('read')])).toEqual([
      'tool:bash',
      'command:validate',
      'tool:read',
    ]);
  });

  test('folds a run of consecutive tool calls into one group', () => {
    expect(
      serializeGroups([text('a'), tool('read'), tool('grep'), tool('edit'), text('b')]),
    ).toEqual(['text:a', 'group(tool:read, tool:grep, tool:edit)', 'text:b']);
  });

  test('folds thinking into the run it sits in', () => {
    expect(serializeGroups([tool('read'), think('hm'), tool('edit')])).toEqual([
      'group(tool:read, think:hm, tool:edit)',
    ]);
  });

  test('groups a thinking-only run', () => {
    expect(serializeGroups([think('one'), think('two')])).toEqual(['group(think:one, think:two)']);
  });

  test('leaves a lone tool call or thought ungrouped', () => {
    expect(serializeGroups([text('a'), tool('read'), text('b'), think('hm')])).toEqual([
      'text:a',
      'tool:read',
      'text:b',
      'think:hm',
    ]);
  });

  test('groups each run separately when prose interrupts them', () => {
    expect(serializeGroups([tool('a1'), think('t'), text('mid'), tool('b1'), tool('b2')])).toEqual([
      'group(tool:a1, think:t)',
      'text:mid',
      'group(tool:b1, tool:b2)',
    ]);
  });

  test('passes an empty list through', () => {
    expect(serializeGroups([])).toEqual([]);
  });
});

describe('countLabel', () => {
  test('names both kinds when the run holds both', () => {
    expect(countLabel(3, 2)).toBe('3 tool calls · 2 thoughts');
  });

  test('omits a kind the run has none of', () => {
    expect(countLabel(3, 0)).toBe('3 tool calls');
    expect(countLabel(0, 2)).toBe('2 thoughts');
  });

  test('singularizes a count of one', () => {
    expect(countLabel(1, 1)).toBe('1 tool call · 1 thought');
  });
});
