import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentSelection, PromptRequest } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type { AgentImageData } from '@noemata/specs/api/agent/agent_image.ts';
import type { AgentView } from '@noemata/specs/api/agent/agent_view.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { ResponseError } from '@noemata/tinyschema/oats';
import { readServerSentEvents } from '@noemata/api-client/server_sent_events.ts';
import { ClientContext } from '../../client/client_provider_context.tsx';
import type { AgentSessionTurn } from './agent_session_items.ts';
import { useAgentSession } from './use_agent_session.ts';

/** Returns the event stream for the turn of a prompt that the panel sent. */
type PromptHandler = (request: {
  body: PromptRequest;
  signal: AbortSignal;
}) => Response | Promise<Response>;
let promptHandler: PromptHandler;
/** Most recent prompt request body. */
let promptBody: PromptRequest;
/** Delays the answer to each prompt request until it resolves. */
let promptGate: Promise<void>;
/** The prompt requests that the panel sent, by message ID. */
let prompts: Map<string, PromptRequest>;

type PendingPrompt = { message_id: string; text: string };

/** Returns the stored session detail. */
type DetailResult = {
  status: 200;
  data: {
    provider: AgentProviderId;
    title: string;
    status: 'idle' | 'running';
    events: unknown[];
    running: PendingPrompt | null;
    queued: PendingPrompt[];
    selection: AgentSelection | null;
  };
};
let sessionGet: (sessionId: string) => Promise<DetailResult>;
/** Returns the event stream for a stored session's running turn. */
let sessionEvents: (sessionId: string) => Response;
/** Abort signal for the latest session load. */
let replaySignal: AbortSignal | undefined;
/** Sessions the panel asked the server to stop. */
let stopPosts: string[];
/** Sessions the panel asked the server to interrupt. */
let interruptPosts: string[];
/** Titles the panel asked the server to set. */
let titles: unknown[];
/** Sessions the panel asked the server to delete. */
let deletes: string[];
/** Queued prompts the panel asked the server to remove, as `session/message`. */
let queueDeletes: string[];
/** The error of the next delete requests, if they fail. */
let deleteError: Error | undefined;

// Routes requests to test handlers and parses SSE responses.
const mockClient = {
  get: async (
    path: string,
    opts?: { path?: { sessionId: string; messageId?: string }; signal?: AbortSignal },
  ) => {
    if (path === '/internal/agent/sessions/{sessionId}' && opts?.path) {
      replaySignal = opts.signal;
      return sessionGet(opts.path.sessionId);
    }
    if (
      path === '/internal/agent/sessions/{sessionId}/messages/{messageId}/events' &&
      opts?.path?.messageId &&
      opts.signal
    ) {
      const body = prompts.get(opts.path.messageId);
      const response = body
        ? withUserEvent(body, await promptHandler({ body, signal: opts.signal }))
        : sessionEvents(opts.path.sessionId);
      return { status: 200, data: readServerSentEvents(response.body!) };
    }
    throw new Error(`unexpected client.get(${path})`);
  },
  post: async (
    path: string,
    opts?: { json?: PromptRequest | { title: string }; path?: { sessionId: string } },
  ) => {
    if (path === '/internal/agent/sessions/{sessionId}/title' && opts?.path && opts.json) {
      titles.push({ sessionId: opts.path.sessionId, ...opts.json });
      return { status: 200, data: opts.json };
    }
    if (path === '/internal/agent/prompt' && opts?.json && 'message_id' in opts.json) {
      await promptGate;
      promptBody = opts.json;
      prompts.set(opts.json.message_id, opts.json);
      return { status: 200, data: { message_id: opts.json.message_id } };
    }
    if (path === '/internal/agent/sessions/{sessionId}/stop' && opts?.path) {
      stopPosts.push(opts.path.sessionId);
      return { status: 200, data: { stopped: true } };
    }
    if (path === '/internal/agent/sessions/{sessionId}/interrupt' && opts?.path) {
      interruptPosts.push(opts.path.sessionId);
      return { status: 200, data: { interrupted: true } };
    }
    throw new Error(`unexpected client.post(${path})`);
  },
  delete: async (path: string, opts: { path: { sessionId: string; messageId?: string } }) => {
    if (path === '/internal/agent/sessions/{sessionId}/queue/{messageId}') {
      queueDeletes.push(`${opts.path.sessionId}/${opts.path.messageId}`);
      return { status: 200, data: { removed: true } };
    }
    if (path !== '/internal/agent/sessions/{sessionId}') {
      throw new Error(`unexpected client.delete(${path})`);
    }
    deletes.push(opts.path.sessionId);
    if (deleteError) {
      throw deleteError;
    }
    return { status: 200, data: { session_id: opts.path.sessionId } };
  },
} as unknown as APIClient;

const MODELS = [
  { name: '', label: 'Opus', effort_levels: ['low' as const, 'medium' as const, 'high' as const] },
  { name: 'opus', label: 'Opus', effort_levels: ['medium' as const, 'max' as const] },
  { name: 'haiku', label: 'Haiku' },
];

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(ClientContext.Provider, { value: mockClient }, children);

function renderSession(options?: Partial<Parameters<typeof useAgentSession>[0]>) {
  return renderHook(
    () => useAgentSession({ provider: 'claude_code', onProviderChange: vi.fn(), ...options }),
    { wrapper },
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorageStore.clearCache();
  replaySignal = undefined;
  stopPosts = [];
  interruptPosts = [];
  deletes = [];
  queueDeletes = [];
  titles = [];
  deleteError = undefined;
  prompts = new Map();
  promptGate = Promise.resolve();
});

const encoder = new TextEncoder();

/** Starts the stream with the turn's user event, as the server does. */
function withUserEvent(body: PromptRequest, response: Response): Response {
  const user = { user: { prompts: [{ message_id: body.message_id, text: body.text }] } };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(user)}\n\n`));
      const reader = response.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        controller.enqueue(value);
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

const RESULT = {
  result: { session_id: 'live-session', is_error: false, total_cost_usd: 0, num_turns: 1 },
};

/** Returns an SSE response containing `events` and a result. */
function streamResponse(events: unknown[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of [...events, RESULT]) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

/** Returns an SSE response that the test can write events to. */
function openStreamResponse(): {
  response: Response;
  push(event: unknown): void;
  close(): void;
} {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
  });
  return {
    response: new Response(body, { status: 200 }),
    push(event) {
      stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close() {
      stream.close();
    },
  };
}

/** A stored-session detail result, as the typed client returns it. */
function detail(
  title: string,
  events: unknown[],
  running: PendingPrompt | null = null,
  selection: AgentSelection | null = null,
): DetailResult {
  return {
    status: 200,
    data: {
      provider: 'claude_code',
      title,
      status: running ? 'running' : 'idle',
      events,
      running,
      queued: [],
      selection,
    },
  };
}

/** Session load result resolved by each test. */
function deferredDetail(): { promise: Promise<DetailResult>; resolve(result: DetailResult): void } {
  let resolve!: (result: DetailResult) => void;
  const promise = new Promise<DetailResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Holds the answers to prompt requests until `resolve` is called. */
function gatePrompts(): { resolve(): void } {
  let resolve!: () => void;
  promptGate = new Promise<void>((r) => {
    resolve = r;
  });
  return { resolve };
}

/** Waits for pending requests and state updates. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Converts turns to `role:text` strings for assertions. */
function texts(turns: AgentSessionTurn[]): string[] {
  return turns.flatMap((turn) =>
    turn.items
      .filter((item): item is Extract<typeof item, { kind: 'text' }> => item.kind === 'text')
      .map((item) => `${turn.role}:${item.text}`),
  );
}

describe('useAgentSession', () => {
  it('keeps the open transcript and surfaces an error when a session loads empty', async () => {
    promptHandler = () => streamResponse([{ text: { text: 'live answer' } }]);
    sessionGet = async () => detail('Untitled', []); // empty stored session

    const { result } = renderSession();

    await act(async () => result.current.send('hello'));
    await flush();
    expect(result.current.status).toBe('idle');
    expect(texts(result.current.turns)).toEqual(['user:hello', 'assistant:live answer']);

    await act(async () => result.current.openSession('11111111-1111-1111-1111-111111111111'));
    await flush();

    // The transcript remains visible, and the failure is reported.
    expect(texts(result.current.turns)).toEqual(['user:hello', 'assistant:live answer']);
    expect(result.current.error).toBe('Session is empty or could not be found.');
    expect(result.current.status).toBe('idle');
  });

  it('keeps the open transcript when a session fails to load', async () => {
    promptHandler = () => streamResponse([{ text: { text: 'live answer' } }]);
    sessionGet = async () => {
      throw new ResponseError('Not Found', { code: 'unknown', statusCode: 404 });
    };

    const { result } = renderSession();

    await act(async () => result.current.send('hello'));
    await flush();
    expect(texts(result.current.turns)).toEqual(['user:hello', 'assistant:live answer']);

    await act(async () => result.current.openSession('22222222-2222-2222-2222-222222222222'));
    await flush();

    expect(texts(result.current.turns)).toEqual(['user:hello', 'assistant:live answer']);
    expect(result.current.error).toBe('Not Found');
  });

  it('does not let a superseded load clobber status or contaminate the new transcript', async () => {
    const a = deferredDetail();
    const b = deferredDetail();
    sessionGet = (id) => (id === 'sess-a' ? a.promise : b.promise);

    const { result } = renderSession();

    await act(async () => result.current.openSession('sess-a'));
    await flush();
    expect(result.current.status).toBe('streaming');

    // Supersede A with B before A resolves.
    await act(async () => result.current.openSession('sess-b'));
    await flush();

    // A late response from A must not replace B or change its status.
    a.resolve(detail('A title', [{ text: { text: 'from A' } }]));
    await flush();
    expect(result.current.status).toBe('streaming');
    expect(texts(result.current.turns)).not.toContain('assistant:from A');

    // B replaces the transcript and completes the load.
    b.resolve(detail('B title', [{ text: { text: 'from B' } }]));
    await flush();
    expect(result.current.status).toBe('idle');
    expect(texts(result.current.turns)).toEqual(['assistant:from B']);
    expect(result.current.sessionId).toBe('sess-b');
    expect(result.current.title).toBe('B title');
  });

  it('uses the endpoint title for an opened session and falls back after reset', async () => {
    sessionGet = async () =>
      detail('Tidy summary title', [
        { user: { prompts: [{ message_id: 'u1', text: 'the raw first prompt line' }] } },
      ]);

    const { result } = renderSession();

    await act(async () => result.current.openSession('sess-a'));
    await flush();

    // The endpoint title takes precedence over the first user line.
    expect(result.current.title).toBe('Tidy summary title');

    await act(async () => result.current.reset());
    expect(result.current.title).toBeUndefined();
  });

  it('places a command under its tool call and updates its exit code and screenshot', async () => {
    const image = { id: 'image-1', name: 'checkout.png', media_type: 'image/png' as const };
    const command = (exitCode: number | null) => ({
      command: {
        id: 'c1',
        tool_use_id: 't1',
        argv: ['run', 'services/checkout'],
        exit_code: exitCode,
        duration_ms: exitCode === null ? null : 40,
        ...(exitCode !== null && { image }),
      },
    });
    sessionGet = async () =>
      detail('Session', [
        { user: { prompts: [{ message_id: 'u1', text: 'check the page' }] } },
        { tool_use: { id: 't1', name: 'Bash', input: { command: 'noemata run' } } },
        { tool_use: { id: 't2', name: 'Read', input: {} } },
        command(null),
        command(1),
      ]);

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(
      result.current.turns[1]!.items.map((item) =>
        item.kind === 'command'
          ? `command:${item.argv.join(' ')}:${item.exitCode}:${item.image?.src}`
          : item.kind,
      ),
    ).toEqual([
      'tool',
      'command:run services/checkout:1:/internal/agent/sessions/sess-a/images/image-1',
      'tool',
    ]);
  });

  it("shows the files a turn changed after the turn's other items", async () => {
    const files = [{ path: 'page.md', kind: 'modified' }];
    sessionGet = async () =>
      detail('Session', [
        { user: { prompts: [{ message_id: 'u1', text: 'edit the page' }] } },
        { text: { text: 'Done.' } },
        { file_changes: { turn: 1, files } },
        { user: { prompts: [{ message_id: 'u2', text: 'thanks' }] } },
      ]);

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(result.current.turns.map((turn) => turn.items.map((item) => item.kind))).toEqual([
      ['text'],
      ['text', 'file_changes'],
      ['text'],
    ]);
    expect(result.current.turns[1]!.items[1]).toEqual({ kind: 'file_changes', turn: 1, files });
  });

  it('uses the first user line as the title for a fresh live conversation', async () => {
    promptHandler = () => streamResponse([{ text: { text: 'answer' } }]);

    const { result } = renderSession();

    await act(async () => result.current.send('what is the time?'));
    await flush();

    expect(result.current.title).toBe('what is the time?');
  });

  it('restores the last opened session on a fresh mount', async () => {
    sessionGet = async (id) =>
      id === 'sess-x'
        ? detail('Saved title', [
            { user: { prompts: [{ message_id: 'u2', text: 'prior prompt' }] } },
            { text: { text: 'prior answer' } },
          ])
        : detail('Untitled', []);

    const first = renderSession();
    await act(async () => first.result.current.openSession('sess-x'));
    await flush();
    expect(first.result.current.title).toBe('Saved title');
    first.unmount();

    // A new hook instance reopens the saved session.
    const second = renderSession();
    await flush();
    expect(second.result.current.title).toBe('Saved title');
    expect(texts(second.result.current.turns)).toEqual([
      'user:prior prompt',
      'assistant:prior answer',
    ]);
    expect(second.result.current.sessionId).toBe('sess-x');
  });

  it('clears a stored session that no longer exists, without surfacing an error', async () => {
    let exists = true;
    const sessionCalls: string[] = [];
    sessionGet = async (id) => {
      if (id === 'sess-gone') {
        sessionCalls.push(id);
        return detail('Gone', exists ? [{ text: { text: 'hi' } }] : []);
      }
      return detail('Untitled', []);
    };

    const first = renderSession();
    await act(async () => first.result.current.openSession('sess-gone'));
    await flush();
    first.unmount();

    exists = false; // the session was deleted on disk between visits

    const second = renderSession();
    await flush();
    expect(second.result.current.error).toBeUndefined();
    expect(second.result.current.turns).toEqual([]);
    expect(sessionCalls).toEqual(['sess-gone', 'sess-gone']); // initial open + restore attempt
    second.unmount();

    // A later mount does not fetch the cleared session.
    const third = renderSession();
    await flush();
    expect(sessionCalls).toHaveLength(2);
    expect(third.result.current.status).toBe('idle');
  });

  it('uses configured effort initially and preserves an explicit saved selection', () => {
    const first = renderSession({ initialEffort: 'high' });
    expect(first.result.current.effort).toBe('high');
    act(() => first.result.current.setEffort('low'));
    first.unmount();
    const second = renderSession({ initialEffort: 'high' });
    expect(second.result.current.effort).toBe('low');
    act(() => second.result.current.setProvider('codex', '', 'xhigh'));
    expect(second.result.current.effort).toBe('xhigh');
  });

  it('sends the selected effort level with a prompt', async () => {
    const bodies: PromptRequest[] = [];
    promptHandler = (request) => {
      bodies.push(request.body);
      return streamResponse([{ text: { text: 'reply' } }]);
    };

    const { result } = renderSession({ models: MODELS });
    await act(async () => {
      result.current.send('first');
    });
    await flush();
    await act(async () => {
      result.current.setEffort('high');
    });
    await act(async () => {
      result.current.send('second');
    });
    await flush();
    await act(async () => {
      result.current.setModel('haiku');
    });
    await act(async () => {
      result.current.send('third');
    });
    await flush();

    // Haiku takes no effort level; the selected level stays for other models.
    expect(result.current.effort).toBe('high');
    expect(bodies.map(({ model, effort }) => ({ model, effort }))).toEqual([
      { model: undefined, effort: 'medium' },
      { model: undefined, effort: 'high' },
      { model: 'haiku', effort: undefined },
    ]);
  });

  it('selects the model and effort of an opened session and keeps them for a new session', async () => {
    sessionGet = async () =>
      detail('Saved', [{ user: { prompts: [{ message_id: 'u1', text: 'prior' }] } }], null, {
        model: 'opus',
        effort: 'max',
      });

    const first = renderSession({ models: MODELS });
    await act(async () => first.result.current.openSession('sess-x'));
    await flush();
    expect(first.result.current).toMatchObject({ model: 'opus', effort: 'max' });

    await act(async () => first.result.current.reset());
    expect(first.result.current).toMatchObject({ model: 'opus', effort: 'max' });
    first.unmount();

    // A later visit starts with the selection of the last session.
    sessionGet = async () => detail('Untitled', []);
    const second = renderSession({ models: MODELS, initialModel: 'sonnet' });
    await flush();
    expect(second.result.current).toMatchObject({ model: 'opus', effort: 'max' });
  });

  it('keeps the selection when the opened session has none', async () => {
    sessionGet = async () =>
      detail('Saved', [{ user: { prompts: [{ message_id: 'u1', text: 'prior' }] } }]);

    const { result } = renderSession({ initialModel: 'sonnet' });
    await act(async () => result.current.openSession('sess-x'));
    await flush();

    expect(result.current).toMatchObject({ model: 'sonnet', effort: 'medium' });
  });

  it('keeps the in-flight load until the user starts a new conversation', async () => {
    const a = deferredDetail();
    sessionGet = () => a.promise;
    promptHandler = () => streamResponse([{ text: { text: 'reply' } }]); // the POST turn

    const { result } = renderSession();

    await act(async () => result.current.openSession('sess-a'));
    await flush();
    expect(replaySignal?.aborted).toBe(false);

    expect(result.current.send('interrupt')).toBe(false);
    expect(replaySignal?.aborted).toBe(false);
    act(() => result.current.reset());
    expect(replaySignal?.aborted).toBe(true);
    expect(result.current.status).toBe('idle');
  });

  it('closes the event stream when the panel unmounts, without stopping the turn', async () => {
    let turnSignal: AbortSignal | undefined;
    const stream = openStreamResponse();
    promptHandler = (request) => {
      turnSignal = request.signal;
      return stream.response;
    };

    const { result, unmount } = renderSession();

    await act(async () => {
      result.current.send('hello');
    });
    await flush();
    expect(turnSignal?.aborted).toBe(false);

    unmount();

    expect(turnSignal?.aborted).toBe(true);
    expect(stopPosts).toEqual([]);
  });

  it('follows the running turn of an opened session', async () => {
    sessionGet = async () =>
      detail('Running', [{ user: { prompts: [{ message_id: 'm1', text: 'long task' }] } }], {
        message_id: 'm1',
        text: 'long task',
      });
    sessionEvents = () => streamResponse([{ text: { text: 'still working' } }]);

    const { result } = renderSession();

    await act(async () => result.current.openSession('sess-running'));
    await flush();

    expect(texts(result.current.turns)).toEqual(['user:long task', 'assistant:still working']);
    expect(result.current.status).toBe('idle');
  });

  it('stops the turn on the server and shows the stored session', async () => {
    const stream = openStreamResponse();
    promptHandler = () => stream.response;
    sessionGet = async () =>
      detail('Stopped', [
        { user: { prompts: [{ message_id: 'u3', text: 'hello' }] } },
        { text: { text: 'partial answer' } },
      ]);

    const { result } = renderSession();

    await act(async () => {
      result.current.send('hello');
    });
    await flush();
    await act(async () => result.current.stop());
    expect(result.current.status).toBe('streaming');

    stream.close();
    await flush();

    expect(stopPosts).toEqual([promptBody.session_id]);
    expect(texts(result.current.turns)).toEqual(['user:hello', 'assistant:partial answer']);
    expect(result.current.status).toBe('idle');
  });

  it('starts a new conversation for /clear and leaves the running turn alone', async () => {
    const stream = openStreamResponse();
    promptHandler = () => stream.response;
    const { result } = renderSession();
    await act(async () => {
      result.current.send('hello');
    });
    await flush();
    const first = promptBody.session_id;

    let dispatched: boolean | undefined;
    await act(async () => {
      dispatched = result.current.send('/clear');
    });
    await flush();

    expect(dispatched).toBe(true);
    expect(result.current).toMatchObject({ turns: [], sessionId: undefined, status: 'idle' });
    expect(stopPosts).toEqual([]);
    expect(titles).toEqual([]);

    // The next prompt starts another session.
    promptHandler = () => streamResponse([]);
    await act(async () => {
      result.current.send('again');
    });
    await flush();
    expect(promptBody).toMatchObject({ text: 'again', new_session: true });
    expect(promptBody.session_id).not.toBe(first);
    stream.close();
  });

  it('names the conversation it leaves for /clear with a title', async () => {
    sessionGet = async () =>
      detail('Saved', [{ user: { prompts: [{ message_id: 'u1', text: 'prior' }] } }]);
    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-x'));
    await flush();

    await act(async () => {
      result.current.send('/clear checkout errors');
    });
    await flush();

    expect(titles).toEqual([{ sessionId: 'sess-x', title: 'checkout errors' }]);
    expect(result.current).toMatchObject({ turns: [], sessionId: undefined });
  });

  it('deletes the active session and clears the panel', async () => {
    sessionGet = async () =>
      detail('Saved', [{ user: { prompts: [{ message_id: 'u1', text: 'prior' }] } }]);
    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-x'));
    await flush();

    await act(async () => result.current.deleteSession());
    await flush();

    expect(deletes).toEqual(['sess-x']);
    expect(result.current).toMatchObject({ turns: [], sessionId: undefined, error: undefined });

    // A later mount does not restore the deleted session.
    sessionGet = async () => {
      throw new Error('the deleted session was loaded');
    };
    const later = renderSession();
    await flush();
    expect(later.result.current).toMatchObject({ turns: [], error: undefined });
  });

  it('reports a deletion that fails', async () => {
    sessionGet = async () =>
      detail('Saved', [{ user: { prompts: [{ message_id: 'u1', text: 'prior' }] } }]);
    deleteError = new Error('The turn did not stop.');
    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-x'));
    await flush();

    await act(async () => result.current.deleteSession());
    await flush();

    expect(result.current.error).toBe('The conversation was not deleted: The turn did not stop.');
  });

  it('sends the current view with the prompt', async () => {
    promptHandler = () => streamResponse([]);
    const view: AgentView = {
      title: 'Checkout',
      path: 'services/checkout',
      frame: null,
      file: null,
      open_notebook: null,
      context: null,
      meta: [],
    };

    const { result } = renderSession({ currentView: () => view });
    await act(async () => {
      result.current.send('hello');
    });
    await flush();

    expect(promptBody).toMatchObject({ text: 'hello', current_view: view, new_session: true });
    expect(result.current.turns[0]?.items).toEqual([
      { kind: 'text', text: 'hello' },
      { kind: 'note', text: 'Viewing Checkout' },
    ]);
  });

  it('sends attached blocks with the prompt and notes them in the transcript', async () => {
    promptHandler = () => streamResponse([]);
    const block: AgentBlock = {
      title: 'Latency',
      file: null,
      line: null,
      frame_id: 'services/checkout',
      block: { '@block/text': 'x' },
      warnings: [],
    };

    const { result } = renderSession();
    await act(async () => {
      result.current.send('hello', {
        blocks: [block, { ...block, title: 'Errors' }],
        images: [],
        issues: [],
      });
    });
    await flush();

    expect(promptBody).toMatchObject({
      text: 'hello',
      blocks: [block, { ...block, title: 'Errors' }],
    });
    expect(result.current.turns[0]?.items).toEqual([
      { kind: 'text', text: 'hello' },
      { kind: 'note', text: 'Attached Latency, Errors' },
    ]);
  });

  it('sends attached images with the prompt and shows them in the transcript', async () => {
    promptHandler = () => streamResponse([]);
    const image: AgentImageData = { name: 'chart.png', media_type: 'image/png', data: 'AQID' };

    const { result } = renderSession();
    await act(async () => {
      result.current.send('what is this?', { blocks: [], images: [image], issues: [] });
    });
    await flush();

    expect(promptBody).toMatchObject({ text: 'what is this?', images: [image] });
    expect(result.current.turns[0]?.items).toEqual([
      { kind: 'text', text: 'what is this?' },
      { kind: 'prompt_image', image: { name: 'chart.png', src: 'data:image/png;base64,AQID' } },
    ]);
  });

  it('shows stored prompt images and lists attachments when the session has no image files', async () => {
    const stored =
      'why?\n\n<attached_images>\n[{"name":"chart.png","media_type":"image/png","path":"/p"}]' +
      '\n</attached_images>';
    const image = { id: 'image-1', name: 'chart.png', media_type: 'image/png' as const };
    sessionGet = async () =>
      detail(stored, [
        { user: { prompts: [{ message_id: 'm1', text: stored, images: [image] }] } },
        { user: { prompts: [{ message_id: 'm2', text: stored }] } },
      ]);

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(result.current.turns.map((turn) => turn.items)).toEqual([
      [
        { kind: 'text', text: 'why?' },
        {
          kind: 'prompt_image',
          image: { name: 'chart.png', src: '/internal/agent/sessions/sess-a/images/image-1' },
        },
      ],
      [
        { kind: 'text', text: 'why?' },
        { kind: 'note', text: 'Attached chart.png' },
      ],
    ]);
  });

  it('renders a note for the blocks of a stored prompt', async () => {
    const stored =
      'why?\n\n<attached_blocks>\n[{"title":"Latency"}]\n</attached_blocks>' +
      '\n\n<current_view>\n{"title":"Checkout"}\n</current_view>';
    sessionGet = async () =>
      detail(stored, [{ user: { prompts: [{ message_id: 'm1', text: stored }] } }]);

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(result.current.title).toBe('why?');
    expect(result.current.turns[0]?.items).toEqual([
      { kind: 'text', text: 'why?' },
      { kind: 'note', text: 'Attached Latency' },
      { kind: 'note', text: 'Viewing Checkout' },
    ]);
  });

  it('follows each queued prompt after the running turn ends', async () => {
    const first = openStreamResponse();
    promptHandler = ({ body }) =>
      body.text === 'first'
        ? first.response
        : streamResponse([{ text: { text: 'second answer' } }]);

    const { result } = renderSession();
    await act(async () => {
      result.current.send('first');
    });
    await flush();
    await act(async () => {
      result.current.send('second');
    });
    await flush();
    first.push({ text: { text: 'first answer' } });
    first.push(RESULT);
    first.close();
    await flush();

    expect(texts(result.current.turns)).toEqual([
      'user:first',
      'assistant:first answer',
      'user:second',
      'assistant:second answer',
    ]);
    expect(promptBody).toMatchObject({ text: 'second', new_session: false });
    expect(result.current.status).toBe('idle');
  });

  it('lists a prompt sent during a turn as queued until its turn starts', async () => {
    const first = openStreamResponse();
    promptHandler = ({ body }) =>
      body.text === 'first'
        ? first.response
        : streamResponse([{ text: { text: 'second answer' } }]);

    const { result } = renderSession();
    await act(async () => {
      result.current.send('first');
    });
    await flush();
    await act(async () => {
      result.current.send('second');
    });
    await flush();

    expect(texts(result.current.turns)).toEqual(['user:first']);
    expect(result.current.queued).toEqual([{ messageId: expect.any(String), text: 'second' }]);
    act(() => result.current.sendNow());
    expect(interruptPosts).toEqual([result.current.sessionId]);

    first.push({ text: { text: 'first answer' } });
    first.push(RESULT);
    first.close();
    await flush();

    expect(result.current.queued).toEqual([]);
    expect(texts(result.current.turns)).toEqual([
      'user:first',
      'assistant:first answer',
      'user:second',
      'assistant:second answer',
    ]);
  });

  it.each(['claude_code', 'codex', 'pi'] as const)(
    'removes a queued prompt from the panel and requests server removal (%s)',
    async (provider) => {
      const first = openStreamResponse();
      promptHandler = () => first.response;
      const { result } = renderSession({ provider });
      await act(async () => {
        result.current.send('first');
      });
      await flush();
      await act(async () => {
        result.current.send('second');
      });
      await flush();
      const [queued] = result.current.queued;

      act(() => result.current.removeQueued(queued!.messageId));
      await flush();

      expect(result.current.queued).toEqual([]);
      expect(queueDeletes).toEqual([`${result.current.sessionId}/${queued!.messageId}`]);
      first.push(RESULT);
      first.close();
      await flush();
      expect(texts(result.current.turns)).toEqual(['user:first']);
      expect(result.current.status).toBe('idle');
    },
  );

  it.each(['claude_code', 'codex', 'pi'] as const)(
    'shows the prompts that one turn answers under the first prompt (%s)',
    async (provider) => {
      const first = openStreamResponse();
      const second = openStreamResponse();
      // The third prompt's stream is never requested: the second prompt's turn answers it.
      promptHandler = ({ body }) =>
        body.text === 'first'
          ? first.response
          : body.text === 'second'
            ? second.response
            : streamResponse([{ text: { text: 'third answered alone' } }]);

      const { result } = renderSession({ provider });
      await act(async () => {
        result.current.send('first');
      });
      await flush();
      await act(async () => {
        result.current.send('second');
      });
      await act(async () => {
        result.current.send('third');
      });
      await flush();
      expect(result.current.queued.map((prompt) => prompt.text)).toEqual(['second', 'third']);
      first.push({ text: { text: 'first answer' } });
      first.push(RESULT);
      first.close();
      await flush();
      expect(result.current.queued.map((prompt) => prompt.text)).toEqual(['third']);

      // The server starts one turn for both queued prompts.
      const ids = [...prompts.values()].map((body) => body.message_id);
      second.push({
        user: {
          prompts: [
            { message_id: ids[1], text: 'second' },
            { message_id: ids[2], text: 'third' },
          ],
        },
      });
      second.push({ text: { text: 'both answered' } });
      second.push(RESULT);
      second.close();
      await flush();

      expect(result.current.queued).toEqual([]);
      expect(texts(result.current.turns)).toEqual([
        'user:first',
        'assistant:first answer',
        'user:second',
        'user:third',
        'assistant:both answered',
      ]);
      expect(result.current.turns.map((turn) => turn.id)).toEqual([
        `u:${ids[0]}`,
        expect.any(String),
        `u:${ids[1]}`,
        expect.any(String),
      ]);
      expect(result.current.status).toBe('idle');
    },
  );

  it('merges the stored prompts of one turn and keeps the latest context usage', async () => {
    sessionGet = async () =>
      detail('first', [
        {
          user: {
            prompts: [
              { message_id: 'm1', text: 'first' },
              {
                message_id: 'm2',
                text: 'second\n\n<current_view>\n{"title":"Checkout"}\n</current_view>',
              },
            ],
          },
        },
        { usage: { context_tokens: 1200 } },
        { text: { text: 'answer' } },
        { usage: { context_tokens: 2400 } },
        { context_window: { tokens: 200_000 } },
      ]);

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(result.current.turns[0]?.items).toEqual([
      { kind: 'text', text: 'first' },
      { kind: 'text', text: 'second' },
      { kind: 'note', text: 'Viewing Checkout' },
    ]);
    expect(result.current.usage).toEqual({ contextTokens: 2400, contextWindow: 200_000 });
    act(() => result.current.reset());
    expect(result.current.usage).toBeUndefined();
  });

  it('shows the queued prompts of an opened session until their turn starts', async () => {
    const running = openStreamResponse();
    sessionEvents = () => running.response;
    sessionGet = async () => ({
      status: 200,
      data: {
        provider: 'claude_code',
        title: 'first',
        status: 'running',
        events: [{ user: { prompts: [{ message_id: 'm1', text: 'first' }] } }],
        running: { message_id: 'm1', text: 'first' },
        queued: [{ message_id: 'm2', text: 'second' }],
        selection: null,
      },
    });

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(texts(result.current.turns)).toEqual(['user:first']);
    expect(result.current.queued).toEqual([{ messageId: 'm2', text: 'second' }]);
    running.push({ user: { prompts: [{ message_id: 'm1', text: 'first' }] } });
    running.push({ text: { text: 'first answer' } });
    running.push(RESULT);
    running.close();
    const second = openStreamResponse();
    sessionEvents = () => second.response;
    await flush();

    // The queued prompt joins the transcript when its turn's stream starts.
    expect(result.current.queued).toEqual([{ messageId: 'm2', text: 'second' }]);
    second.push({ user: { prompts: [{ message_id: 'm2', text: 'second' }] } });
    await flush();
    expect(result.current.queued).toEqual([]);
    expect(texts(result.current.turns)).toEqual([
      'user:first',
      'assistant:first answer',
      'user:second',
    ]);
    second.push({ text: { text: 'second answer' } });
    second.push(RESULT);
    second.close();
    await flush();
    expect(texts(result.current.turns).at(-1)).toBe('assistant:second answer');
  });

  it('renders a view note for a stored prompt and omits it from the title', async () => {
    const stored = 'why?\n\n<current_view>\n{"title":"Checkout"}\n</current_view>';
    sessionGet = async () =>
      detail(stored, [{ user: { prompts: [{ message_id: 'm1', text: stored }] } }]);

    const { result } = renderSession();
    await act(async () => result.current.openSession('sess-a'));
    await flush();

    expect(result.current.title).toBe('why?');
    expect(result.current.turns[0]?.items).toEqual([
      { kind: 'text', text: 'why?' },
      { kind: 'note', text: 'Viewing Checkout' },
    ]);
  });

  it('follows a prompt whose request is answered after the running turn ends', async () => {
    const first = openStreamResponse();
    promptHandler = ({ body }) =>
      body.text === 'first'
        ? first.response
        : streamResponse([{ text: { text: 'second answer' } }]);
    const { result } = renderSession();
    await act(async () => {
      result.current.send('first');
    });
    await flush();

    const gate = gatePrompts();
    await act(async () => {
      result.current.send('second');
    });
    first.push({ text: { text: 'first answer' } });
    first.push(RESULT);
    first.close();
    await flush();
    gate.resolve();
    await flush();

    expect(texts(result.current.turns)).toEqual([
      'user:first',
      'assistant:first answer',
      'user:second',
      'assistant:second answer',
    ]);
    expect(result.current.status).toBe('idle');
  });

  it('follows both prompts when the second is sent before the first request is answered', async () => {
    promptHandler = ({ body }) => streamResponse([{ text: { text: `${body.text} answer` } }]);
    const gate = gatePrompts();
    const { result } = renderSession();

    await act(async () => {
      result.current.send('first');
    });
    await act(async () => {
      result.current.send('second');
    });
    await flush();
    gate.resolve();
    await flush();

    expect([...prompts.values()].map((body) => body.text)).toEqual(['first', 'second']);
    expect(texts(result.current.turns)).toEqual([
      'user:first',
      'assistant:first answer',
      'user:second',
      'assistant:second answer',
    ]);
    expect(result.current.status).toBe('idle');
  });
});

describe('conversation providers', () => {
  it('selects a provider before the first prompt and keeps the conversation bound', async () => {
    const change = vi.fn();
    promptHandler = () => streamResponse([{ text: { text: 'reply' } }]);
    const { result } = renderSession({ onProviderChange: change });
    act(() => result.current.setProvider('codex', 'large'));
    await act(async () => {
      result.current.send('hello');
    });
    await flush();
    expect(promptBody).toMatchObject({ provider: 'codex', model: 'large' });
    act(() => result.current.setProvider('claude_code', 'opus'));
    await act(async () => {
      result.current.send('again');
    });
    await flush();
    expect(promptBody).toMatchObject({ provider: 'codex', model: 'large' });
    expect(change.mock.calls).toEqual([['codex']]);
  });

  it('waits for a stored session provider before sending another prompt', async () => {
    const pending = deferredDetail();
    sessionGet = () => pending.promise;
    promptHandler = () => streamResponse([{ text: { text: 'reply' } }]);
    const { result } = renderSession();
    act(() => result.current.openSession('saved-codex'));
    expect(result.current.send('too early')).toBe(false);
    const saved = detail('Saved', [
      { user: { prompts: [{ message_id: 'first', text: 'first' }] } },
    ]);
    saved.data.provider = 'codex';
    await act(async () => {
      pending.resolve(saved);
    });
    await flush();
    await act(async () => {
      result.current.send('next');
    });
    await flush();
    expect(promptBody).toMatchObject({ provider: 'codex', session_id: 'saved-codex' });
  });
});

describe('Pi conversations', () => {
  it('keeps the Pi provider and selected model on later prompts and restores saved Pi sessions', async () => {
    promptHandler = () => streamResponse([{ text: { text: 'reply' } }]);
    const { result } = renderSession({
      provider: 'pi',
      initialModel: 'openai/test',
      initialEffort: 'high',
    });
    await act(async () => {
      result.current.send('hello');
    });
    await flush();
    expect(promptBody).toMatchObject({ provider: 'pi', model: 'openai/test' });
    act(() => result.current.setProvider('claude_code', 'opus'));
    await act(async () => {
      result.current.send('continue');
    });
    await flush();
    expect(promptBody).toMatchObject({ provider: 'pi', model: 'openai/test' });
    const saved = detail('Pi history', [
      { user: { prompts: [{ message_id: 'first', text: 'saved prompt' }] } },
    ]);
    saved.data.provider = 'pi';
    sessionGet = async () => saved;
    act(() => result.current.openSession('saved-pi'));
    await flush();
    await act(async () => {
      result.current.send('next');
    });
    await flush();
    expect(promptBody).toMatchObject({ provider: 'pi', session_id: 'saved-pi' });
  });
});
