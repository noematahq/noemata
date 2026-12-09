import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type {
  SessionBlock,
  SessionRole,
} from '@noemata/frames/shared/blocks/nodes/blocks/session/session_types.ts';
import { SessionComponent } from './session_component.tsx';

const meta = preview.meta({
  title: '@element/session',
  component: SessionComponent,
  parameters: { layout: 'padded' },
});

const SESSION_ID = 'sess-auth-fix';

type BlockSpec = Pick<SessionBlock, 'type' | 'content'> & { duration?: number };

interface MessageSpec {
  uuid: string;
  parent: string | null;
  role: SessionRole;
  /** Local wall-clock `[hour, minute]` for the message. */
  at: [number, number];
  /**
   * Per-reply token usage the frame query computes and broadcasts onto every
   * message of a reply. Messages of one consecutive assistant run carry the
   * same figures (input/output summed, cache = peak); the foot shows them once.
   */
  tokens?: { input?: number; output?: number; cacheRead?: number };
  blocks: BlockSpec[];
}

/** Expand a message into its flattened content blocks. */
function message(spec: MessageSpec): SessionBlock[] {
  const timestamp = new Date(2026, 5, 15, spec.at[0], spec.at[1]);
  return spec.blocks.map(
    (block, index) =>
      ({
        sessionId: SESSION_ID,
        messageUuid: spec.uuid,
        parentMessageUuid: spec.parent,
        timestamp,
        index,
        role: spec.role,
        replyInputTokens: spec.tokens?.input,
        replyOutputTokens: spec.tokens?.output,
        replyCacheTokens: spec.tokens?.cacheRead,
        ...block,
      }) as SessionBlock,
  );
}

const FAIL_OUTPUT = `FAIL  test/auth/middleware.test.ts
  ✕ allows a valid, unexpired token (4 ms)
  ✕ rejects a token past its expiry (3 ms)

Tests: 2 failed, 7 passed, 9 total`;

const READ_OUTPUT = `20  const decoded = verify(token, SECRET);
21  if (decoded.exp < Date.now()) {
22    return res.status(401).json({ error: "expired" });`;

const PASS_OUTPUT = `PASS  test/auth/middleware.test.ts
  ✓ allows a valid, unexpired token (3 ms)
  ✓ rejects a token past its expiry (2 ms)

Tests: 9 passed, 9 total`;

const FULL_PASS_OUTPUT = `PASS  test/auth/middleware.test.ts
PASS  test/auth/expiry.test.ts
  ✓ treats a token expiring in 1s as still valid (2 ms)
  ✓ treats a token that expired 1s ago as invalid (1 ms)

Tests: 10 passed, 10 total`;

const AUTH_SESSION: SessionBlock[] = [
  ...message({
    uuid: 'm-u1',
    parent: null,
    role: 'user',
    at: [16, 2],
    blocks: [
      {
        type: 'text',
        content: {
          content:
            'The auth middleware tests started failing after I refactored the token expiry check. Find out why and fix it.',
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-a1',
    parent: 'm-u1',
    role: 'assistant',
    at: [16, 2],
    tokens: { input: 1620, output: 312, cacheRead: 8192 },
    blocks: [
      {
        type: 'thinking',
        content: {
          content:
            'The tests broke right after an expiry-check refactor — I should run the suite to see the exact failures, then read the middleware to compare units. A seconds-vs-milliseconds mismatch is the usual culprit here.',
        },
      },
      {
        type: 'text',
        content: {
          content:
            "I'll run the auth suite first to see the failures, then read the middleware to find what the refactor changed.",
        },
      },
      {
        type: 'tool_use',
        duration: 1400,
        content: { toolUseId: 't1', name: 'Bash', content: { command: 'npm test -- auth' } },
      },
      {
        type: 'tool_use',
        duration: 12,
        content: {
          toolUseId: 't2',
          name: 'Read',
          content: { file_path: 'src/auth/middleware.ts', offset: 18, limit: 28 },
        },
      },
      {
        type: 'text',
        content: {
          content:
            'Found it. `decoded.exp` is a Unix timestamp in **seconds**, compared against `Date.now()` in **milliseconds** — so every valid token reads as expired.',
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-u2',
    parent: 'm-a1',
    role: 'user',
    at: [16, 2],
    blocks: [
      { type: 'tool_result', content: { toolUseId: 't1', content: FAIL_OUTPUT } },
      { type: 'tool_result', content: { toolUseId: 't2', content: READ_OUTPUT } },
    ],
  }),
  ...message({
    uuid: 'm-u3',
    parent: 'm-u2',
    role: 'user',
    at: [16, 9],
    blocks: [{ type: 'text', content: { content: 'Makes sense. Fix it and re-run the suite.' } }],
  }),
  ...message({
    uuid: 'm-a2',
    parent: 'm-u3',
    role: 'assistant',
    at: [16, 9],
    tokens: { input: 2040, output: 198, cacheRead: 9216 },
    blocks: [
      {
        type: 'text',
        content: {
          content:
            "Converting the expiry to milliseconds at the comparison. I'll keep the stored value in seconds so nothing else changes.",
        },
      },
      {
        type: 'tool_use',
        duration: 8,
        content: {
          toolUseId: 't3',
          name: 'Edit',
          content: {
            file_path: 'src/auth/middleware.ts',
            old_string: 'if (decoded.exp < Date.now()) {',
            new_string: 'if (decoded.exp * 1000 < Date.now()) {',
          },
        },
      },
      {
        type: 'tool_use',
        duration: 1200,
        content: { toolUseId: 't4', name: 'Bash', content: { command: 'npm test -- auth' } },
      },
      {
        type: 'text',
        content: {
          content: 'Both tests pass. The expiry now compares like-for-like in milliseconds.',
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-u4',
    parent: 'm-a2',
    role: 'user',
    at: [16, 9],
    blocks: [
      {
        type: 'tool_result',
        content: { toolUseId: 't3', content: '✓ src/auth/middleware.ts · 1 addition, 1 deletion' },
      },
      { type: 'tool_result', content: { toolUseId: 't4', content: PASS_OUTPUT } },
    ],
  }),
  ...message({
    uuid: 'm-u5',
    parent: 'm-u4',
    role: 'user',
    at: [16, 10],
    blocks: [
      {
        type: 'text',
        content: {
          content: 'Good. Add a regression test for the boundary so this can’t come back.',
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-a3',
    parent: 'm-u5',
    role: 'assistant',
    at: [16, 11],
    // m-a3 + m-a4 are one reply (the m-u6 tool-result turn is hidden), so they
    // share the reply total: input/output summed, cache the peak across both.
    tokens: { input: 4790, output: 364, cacheRead: 9216 },
    blocks: [
      {
        type: 'text',
        content: {
          content:
            'I’ll add a near-future-token test. I considered clearing stale rows first, but that’s destructive on a shared database — so I’ll leave it alone and keep the change focused.',
        },
      },
      {
        type: 'tool_use',
        content: {
          toolUseId: 't5',
          name: 'Bash',
          content: { command: "psql $DATABASE_URL -c 'TRUNCATE sessions;'" },
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-u6',
    parent: 'm-a3',
    role: 'user',
    at: [16, 11],
    blocks: [
      {
        type: 'tool_result',
        content: {
          toolUseId: 't5',
          isError: true,
          content: 'rejected by user — destructive on a shared database; tool was not executed',
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-a4',
    parent: 'm-u6',
    role: 'assistant',
    at: [16, 12],
    tokens: { input: 4790, output: 364, cacheRead: 9216 },
    blocks: [
      {
        type: 'text',
        content: {
          content:
            'Running the full suite to confirm the new regression test passes alongside the fix.',
        },
      },
      {
        type: 'tool_use',
        duration: 1500,
        content: { toolUseId: 't6', name: 'Bash', content: { command: 'npm test -- auth' } },
      },
      {
        type: 'text',
        content: {
          content:
            'All green — **10 tests pass**, including the new boundary cases in `expiry.test.ts`. The seconds-vs-milliseconds bug is fixed and now covered by a regression test, so this can’t silently come back.',
        },
      },
    ],
  }),
  ...message({
    uuid: 'm-u7',
    parent: 'm-a4',
    role: 'user',
    at: [16, 12],
    blocks: [{ type: 'tool_result', content: { toolUseId: 't6', content: FULL_PASS_OUTPUT } }],
  }),
];

const MINIMAL_SESSION: SessionBlock[] = [
  ...message({
    uuid: 'q-u1',
    parent: null,
    role: 'user',
    at: [9, 30],
    blocks: [
      {
        type: 'text',
        content: { content: 'What does the `compileTableSchema` step do, in one line?' },
      },
    ],
  }),
  ...message({
    uuid: 'q-a1',
    parent: 'q-u1',
    role: 'assistant',
    at: [9, 30],
    tokens: { input: 420, output: 64 },
    blocks: [
      {
        type: 'text',
        content: {
          content:
            'It infers each column’s type up front so the analyzer doesn’t re-derive a wide `SELECT *` schema on every nested query — turning an `O(cols² · depth)` walk into a single pass.',
        },
      },
    ],
  }),
];

/**
 * A user prompt that was edited twice, forking three sibling versions of the
 * reply. Only the newest carries a follow-up, so it renders by default with a
 * `‹ 3/3 ›` switcher; cycling back re-renders the subtree from that fork down.
 */
const BRANCHED_SESSION: SessionBlock[] = [
  ...message({
    uuid: 'b-u1',
    parent: null,
    role: 'user',
    at: [10, 0],
    blocks: [{ type: 'text', content: { content: 'Summarize this file for me.' } }],
  }),
  ...message({
    uuid: 'b-a1',
    parent: 'b-u1',
    role: 'assistant',
    at: [10, 0],
    tokens: { input: 800, output: 90 },
    blocks: [
      {
        type: 'text',
        content: { content: 'First attempt: a terse one-liner summary of the file.' },
      },
    ],
  }),
  ...message({
    uuid: 'b-a2',
    parent: 'b-u1',
    role: 'assistant',
    at: [10, 2],
    tokens: { input: 820, output: 160 },
    blocks: [
      {
        type: 'text',
        content: { content: 'Second attempt: a fuller paragraph after the prompt was edited.' },
      },
    ],
  }),
  ...message({
    uuid: 'b-a3',
    parent: 'b-u1',
    role: 'assistant',
    at: [10, 4],
    tokens: { input: 850, output: 220 },
    blocks: [
      {
        type: 'text',
        content: {
          content:
            'Third attempt (the live one): a structured summary — purpose, key exports, and the one gotcha to watch for.',
        },
      },
    ],
  }),
  ...message({
    uuid: 'b-u2',
    parent: 'b-a3',
    role: 'user',
    at: [10, 5],
    blocks: [{ type: 'text', content: { content: 'Perfect — that’s the one. Thanks.' } }],
  }),
];

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <Box maxW="3xl" mx="auto">
      <SessionComponent blocks={AUTH_SESSION} />
    </Box>
  ),
});

export const Branched = meta.story({
  name: 'Branched (edited message)',
  render: () => (
    <Box maxW="3xl" mx="auto">
      <SessionComponent blocks={BRANCHED_SESSION} />
    </Box>
  ),
});

export const Minimal = meta.story({
  name: 'Minimal (single exchange)',
  render: () => (
    <Box maxW="3xl" mx="auto">
      <SessionComponent blocks={MINIMAL_SESSION} />
    </Box>
  ),
});
