import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentEvent, AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { SessionDetailResponse } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentView } from '@noemata/specs/api/agent/agent_view.ts';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type { AgentImageData, AgentImageRef } from '@noemata/specs/api/agent/agent_image.ts';
import type { AgentIssue } from '@noemata/specs/api/agent/agent_issue.ts';
import {
  splitPromptContext,
  type PromptContext,
} from '@noemata/specs/api/agent/agent_prompt_context.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { isAbortError, sleep } from '@noemata/std/abort.ts';
import { useClient } from '../../client/use_client.ts';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import type { ToolItemData } from '../elements/session/build_session.ts';
import {
  agentImageURL,
  type AgentCommandItem,
  type AgentPanelItem,
  type AgentSessionImage,
  type AgentSessionTurn,
} from './agent_session_items.ts';
import { resolveDraft } from './agent_commands.ts';
import {
  DEFAULT_EFFORT,
  supportedEffort,
  type AgentEffortLevel,
  type AgentModelOption,
} from './agent_models.ts';

/** `localStorage` key for the last active session ID. */
const LAST_SESSION_KEY = 'noemata:agent:last-session';

/** `localStorage` key for the model and effort level selected last. */
const LAST_SELECTION_KEY = 'noemata:agent:last-selection';

/** The selected model and effort level. */
interface Selection {
  /** Model ID. An empty string selects the agent's default. */
  model: string;
  effort: AgentEffortLevel;
}

/** Delay before reloading a session after its event stream ends early. */
const RELOAD_DELAY_MS = 500;
/** Maximum consecutive session reload failures. */
const MAX_RELOAD_FAILURES = 10;

/** Context passed to the event stream callback. */
interface StreamHelpers {
  /** Applies an event returned for `sessionId`. */
  onEvent: (sessionId: string, event: AgentEvent) => void;
  /**
   * Applies stored events returned for `sessionId` without publishing turns.
   * The caller publishes the turns after applying all events.
   */
  onStoredEvents: (sessionId: string, events: readonly AgentEvent[]) => void;
  signal: AbortSignal;
  isCurrent: () => boolean;
}
export type AgentStatus = 'idle' | 'streaming';

/** Blocks, images, and validation findings attached to one prompt. */
export interface PromptAttachments {
  blocks: readonly AgentBlock[];
  images: readonly AgentImageData[];
  issues: readonly AgentIssue[];
}

const NO_ATTACHMENTS: PromptAttachments = { blocks: [], images: [], issues: [] };

/** A prompt that waits for the running turn to end. */
export interface QueuedPrompt {
  messageId: string;
  /** The prompt's text without its context sections. */
  text: string;
}

/** The context size that the provider reported last. */
export interface AgentContextUsage {
  /** Tokens in the model context after the latest model call. */
  contextTokens: number;
  /** The model's context window in tokens, or `undefined` while the provider has not reported it. */
  contextWindow: number | undefined;
}

export interface AgentSession {
  /** Turns in the current session. */
  turns: AgentSessionTurn[];
  status: AgentStatus;
  /**
   * Stored session title, or the first prompt when no title is available.
   * Undefined before the first turn.
   */
  title: string | undefined;
  /** Session ID after the panel sends its first prompt or opens a session. */
  sessionId: string | undefined;
  /** Error from the active turn, if any. */
  error: string | undefined;
  /** Set when the latest turn failed because the agent needs a new login. */
  loginRequired: AgentLoginRequired | undefined;
  /** Records the result of a login check that runs outside a turn. */
  setLoginRequired(value: AgentLoginRequired | undefined): void;
  /** The prompts that wait for the running turn to end, oldest first. */
  queued: readonly QueuedPrompt[];
  /** The context size after the latest model call, or `undefined` before the provider reports it. */
  usage: AgentContextUsage | undefined;
  /** Selected model ID. An empty string selects the agent's default. */
  model: string;
  /** Choose the model used for subsequent turns. */
  setModel(value: string): void;
  /** Chooses the provider and initial model before the first prompt. */
  setProvider(
    provider: AgentProviderId,
    initialModel: string,
    initialEffort?: AgentEffortLevel,
  ): void;
  /**
   * Selected effort level. The turn uses the level returned by
   * `supportedEffort` for the selected model.
   */
  effort: AgentEffortLevel;
  /** Choose the effort level used for subsequent turns. */
  setEffort(value: AgentEffortLevel): void;
  /**
   * Sends a prompt to the current session, creating a session when needed.
   * Queues it behind earlier turns in that session. Applies leading commands:
   * `/clear` starts a new conversation without
   * sending a prompt. `attached` holds the blocks and images attached to the
   * prompt. Returns `false` when the draft asks for nothing.
   */
  send(text: string, attached?: PromptAttachments): boolean;
  /** Loads and follows a stored session. */
  openSession(id: string): void;
  /** Stops the running turn and removes the session's queued prompts. */
  stop(): void;
  /** Stops the running turn so that the queued prompts start as the next turn. */
  sendNow(): void;
  /** Removes a queued prompt from the panel and requests its removal from the server. */
  removeQueued(messageId: string): void;
  /** Clears the transcript and active session. */
  reset(): void;
  /**
   * Clears the panel and requests server-side deletion. The server stops a
   * running turn; deletion errors appear in the panel.
   */
  deleteSession(): void;
}

/**
 * Starts server-side turns and reads their events. Unmounting aborts the stream
 * while the server turn continues.
 */
export function useAgentSession(options: {
  provider: AgentProviderId;
  onProviderChange(provider: AgentProviderId): void;
  /** Model selected when the browser has stored no selection. */
  initialModel?: string;
  /** Model options, which hold the effort levels each model accepts. */
  models?: readonly AgentModelOption[];
  /** Effort selected when the browser has stored no selection. */
  initialEffort?: AgentEffortLevel;
  /** Returns the current view to include with each prompt. */
  currentView?: () => AgentView | null;
}): AgentSession {
  const providerRef = useRef(options.provider);
  const previousProviderRef = useRef(options.provider);
  if (previousProviderRef.current !== options.provider) {
    previousProviderRef.current = options.provider;
    providerRef.current = options.provider;
  }
  const providerChangeRef = useRef(options.onProviderChange);
  providerChangeRef.current = options.onProviderChange;
  const initialModel = options.initialModel ?? '';
  const initialEffort = options.initialEffort ?? DEFAULT_EFFORT;
  const client = useClient();
  // Read the latest view when `send` runs.
  const currentView = options.currentView;
  const currentViewRef = useRef(currentView);
  useEffect(() => {
    currentViewRef.current = currentView;
  }, [currentView]);
  const [turns, setTurns] = useState<AgentSessionTurn[]>([]);
  const loadingSessionRef = useRef(false);
  const [status, setStatus] = useState<AgentStatus>('idle');
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loginRequired, setLoginRequired] = useState<AgentLoginRequired | undefined>(undefined);
  const [queued, setQueued] = useState<readonly QueuedPrompt[]>([]);
  const [contextTokens, setContextTokens] = useState<number | undefined>(undefined);
  const [contextWindow, setContextWindow] = useState<number | undefined>(undefined);
  // New sessions start with the last saved selection.
  const [storedSelection, setStoredSelection] = useLocalStorage<
    Selection & { provider: AgentProviderId }
  >(LAST_SELECTION_KEY, () => ({
    provider: options.provider,
    model: initialModel,
    effort: initialEffort,
  }));
  const [selection, setSelection] = useState<Selection>(() =>
    storedSelection.provider === options.provider
      ? storedSelection
      : { model: initialModel, effort: initialEffort },
  );
  const selectionRef = useRef(selection);
  // Read the latest model options when `send` runs.
  const models = options.models;
  const modelsRef = useRef(models);
  useEffect(() => {
    modelsRef.current = models;
  }, [models]);
  // Prefer the stored title over the first prompt in the panel header.
  const [openedTitle, setOpenedTitle] = useState<string | undefined>(undefined);

  const [storedSessionId, setStoredSessionId] = useLocalStorage<string | null>(
    LAST_SESSION_KEY,
    () => null,
  );
  // Session ID restored on the first mount.
  const restoreSessionIdRef = useRef(storedSessionId);
  const restoredRef = useRef(false);

  // Mutable event state. `commit` copies it into React state after each event.
  const turnsRef = useRef<AgentSessionTurn[]>([]);
  const assistantTurnRef = useRef<AgentSessionTurn | undefined>(undefined);
  // The sent prompts whose turns have not ended, oldest first.
  const pendingRef = useRef<PendingPrompt[]>([]);
  // Prompt IDs already shown in the transcript; other pending prompts remain queued.
  const shownRef = useRef<Set<string>>(new Set());
  // Settles when every prompt request sent so far has settled. A request starts
  // after the earlier ones, so the server accepts prompts in the order sent.
  const requestsRef = useRef<Promise<void>>(Promise.resolve());
  // The prompt whose turn is streamed. Its events go below that prompt.
  const followedMessageRef = useRef<string | undefined>(undefined);
  // The stream that reads the pending prompts' turns, or null when none does.
  const followingRef = useRef<StreamHelpers | null>(null);
  // The session whose ID this panel created and the server has not accepted yet.
  const createdSessionRef = useRef<string | undefined>(undefined);
  const toolsRef = useRef<Map<string, ToolItemData>>(new Map());
  const commandsRef = useRef<Map<string, AgentCommandItem>>(new Map());
  const sessionIdRef = useRef<string | undefined>(undefined);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | undefined>(undefined);
  // Distinguishes a user stop from an unexpected stream end.
  const stopRequestedRef = useRef(false);
  // Ignore late callbacks after a new stream starts or the session resets.
  const runIdRef = useRef(0);

  // Ignore stream callbacks after unmount.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      runIdRef.current++;
    },
    [],
  );

  const commit = useCallback(() => {
    // Copy turns before updating React state. This captures tool result mutations.
    setTurns(
      turnsRef.current.map((turn) => ({ ...turn, items: turn.items.map((it) => ({ ...it })) })),
    );
    const next = pendingRef.current
      .filter((prompt) => !shownRef.current.has(prompt.messageId))
      .map((prompt) => ({ messageId: prompt.messageId, text: firstText(prompt.turn) }));
    setQueued((current) => (sameQueue(current, next) ? current : next));
  }, []);

  /** Applies `event` returned for `sessionId` and calls `changed` when the turns change. */
  const apply = useCallback((sessionId: string, event: AgentEvent, changed: () => void) => {
    if ('system' in event) {
      sessionIdRef.current = event.system.session_id;
      setSessionId(event.system.session_id);
    } else if ('user' in event) {
      // The turn's prompts go in one transcript turn. A prompt that the panel
      // sent keeps the items built when it was sent, which hold its image data.
      const [first] = event.user.prompts;
      if (first === undefined) {
        return;
      }
      let turn = turnsRef.current.find(
        (candidate) => candidate.id === userTurnId(first.message_id),
      );
      if (turn === undefined) {
        assistantTurnRef.current = undefined;
        turn = userTurn(first.message_id);
        turnsRef.current.push(turn);
      }
      for (const prompt of event.user.prompts) {
        if (shownRef.current.has(prompt.message_id)) {
          continue;
        }
        shownRef.current.add(prompt.message_id);
        const pendingIndex = pendingRef.current.findIndex(
          (pending) => pending.messageId === prompt.message_id,
        );
        const pending = pendingRef.current[pendingIndex];
        // The followed prompt stays pending until its stream ends. Other shown prompts leave the queue.
        if (pending !== undefined && prompt.message_id !== followedMessageRef.current) {
          pendingRef.current.splice(pendingIndex, 1);
        }
        turn.items.push(
          ...(pending?.turn.items ??
            promptItems(
              prompt.text,
              (prompt.images ?? []).map((image) => storedImage(sessionId, image)),
            )),
        );
      }
      changed();
    } else if ('usage' in event) {
      setContextTokens(event.usage.context_tokens);
    } else if ('context_window' in event) {
      setContextWindow(event.context_window.tokens);
    } else if ('text' in event) {
      appendItem(assistantTurn(), { kind: 'text', text: event.text.text });
      changed();
    } else if ('thinking' in event) {
      appendItem(assistantTurn(), { kind: 'thinking', text: event.thinking.text });
      changed();
    } else if ('tool_use' in event) {
      const item: ToolItemData = {
        kind: 'tool',
        name: event.tool_use.name,
        summary: summarize(event.tool_use.input),
        input: event.tool_use.input,
      };
      toolsRef.current.set(event.tool_use.id, item);
      appendItem(assistantTurn(), item);
      changed();
    } else if ('tool_result' in event) {
      const item = toolsRef.current.get(event.tool_result.tool_use_id);
      if (item) {
        item.result = { isError: event.tool_result.is_error, text: event.tool_result.text };
        changed();
      }
    } else if ('command' in event) {
      const { id, tool_use_id, argv, exit_code, duration_ms, image } = event.command;
      const shown = commandsRef.current.get(id);
      if (shown) {
        // The server sends the command again with its final status.
        shown.exitCode = exit_code;
        shown.durationMs = duration_ms;
        shown.image = image && storedImage(sessionId, image);
      } else {
        const item: AgentCommandItem = {
          kind: 'command',
          id,
          argv,
          exitCode: exit_code,
          durationMs: duration_ms,
          image: image && storedImage(sessionId, image),
        };
        commandsRef.current.set(id, item);
        const tool = toolsRef.current.get(tool_use_id);
        if (!tool || !insertAfterTool(turnsRef.current, tool, item)) {
          appendItem(assistantTurn(), item);
        }
      }
      changed();
    } else if ('file_changes' in event) {
      appendItem(assistantTurn(), { kind: 'file_changes', ...event.file_changes });
      changed();
    } else if ('result' in event) {
      sessionIdRef.current = event.result.session_id;
      setSessionId(event.result.session_id);
    } else if ('error' in event) {
      setError(event.error.message);
    } else if ('login_required' in event) {
      setLoginRequired(event.login_required);
    }

    function assistantTurn(): AgentSessionTurn {
      if (!assistantTurnRef.current) {
        const turn: AgentSessionTurn = {
          id: `a${++seqRef.current}`,
          role: 'assistant',
          timestamp: new Date(),
          items: [],
        };
        assistantTurnRef.current = turn;
        // Keep the reply directly below its prompt.
        const promptIndex = turnsRef.current.findIndex(
          (it) => it.id === userTurnId(followedMessageRef.current),
        );
        turnsRef.current.splice(
          promptIndex === -1 ? turnsRef.current.length : promptIndex + 1,
          0,
          turn,
        );
      }
      return assistantTurnRef.current;
    }
  }, []);

  /**
   * Runs one active stream. Starting another stream aborts it and ignores its
   * late events.
   */
  const runStream = useCallback(
    (body: (helpers: StreamHelpers) => Promise<void>) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      stopRequestedRef.current = false;
      const runId = ++runIdRef.current;
      const isCurrent = () => runIdRef.current === runId;
      setStatus('streaming');

      const onEvent = (sessionId: string, event: AgentEvent) => {
        if (!isCurrent()) {
          return;
        }
        apply(sessionId, event, commit);
      };
      const onStoredEvents = (sessionId: string, events: readonly AgentEvent[]) => {
        if (isCurrent()) {
          // Publishing after each event would copy every turn once per event.
          events.forEach((event) => apply(sessionId, event, () => {}));
        }
      };

      void body({ onEvent, onStoredEvents, signal: controller.signal, isCurrent })
        .catch((error: unknown) => {
          if (isCurrent() && !controller.signal.aborted) {
            setError(error instanceof Error ? error.message : String(error));
          }
        })
        .finally(() => {
          if (isCurrent()) {
            setStatus('idle');
          }
        });
    },
    [apply, commit],
  );

  const clearState = useCallback(() => {
    turnsRef.current = [];
    assistantTurnRef.current = undefined;
    pendingRef.current = [];
    toolsRef.current.clear();
    commandsRef.current.clear();
    shownRef.current.clear();
    setTurns([]);
    setQueued([]);
    setContextTokens(undefined);
    setContextWindow(undefined);
    setError(undefined);
    setLoginRequired(undefined);
  }, []);

  /**
   * Follows pending prompt turns in order, each after the server has accepted
   * its prompt. Returns `false` if a stream ends before its turn.
   */
  const followPending = useCallback(
    async (sessionId: string, helpers: StreamHelpers): Promise<boolean> => {
      const { onEvent, signal } = helpers;
      followingRef.current = helpers;
      try {
        for (let prompt = pendingRef.current[0]; prompt; prompt = pendingRef.current[0]) {
          const accepted = await prompt.accepted.then(
            () => true,
            () => false,
          );
          // A newer stream owns the pending prompts after it replaces this one.
          if (followingRef.current !== helpers) {
            return true;
          }
          if (accepted) {
            followedMessageRef.current = prompt.messageId;
            assistantTurnRef.current = undefined;
            const { messageId } = prompt;
            if (
              !(await followMessage({
                client,
                sessionId,
                messageId,
                onEvent: (event) => onEvent(sessionId, event),
                signal,
              }))
            ) {
              return false;
            }
          }
          if (pendingRef.current[0] === prompt) {
            pendingRef.current.shift();
          }
        }
        return true;
      } finally {
        if (followingRef.current === helpers) {
          followingRef.current = null;
          followedMessageRef.current = undefined;
        }
      }
    },
    [client],
  );

  const select = useCallback(
    (next: Selection) => {
      selectionRef.current = next;
      setSelection(next);
      setStoredSelection({ ...next, provider: providerRef.current });
    },
    [setStoredSelection],
  );

  /**
   * Loads session events and follows the turns of its running and queued
   * prompts. Calls `onMissing` when the session has no events and no pending
   * prompt. Retries failed loads and early stream endings.
   */
  const syncSession = useCallback(
    async (
      id: string,
      helpers: StreamHelpers,
      onMissing: () => void,
      recovering: boolean,
      /** Whether to select the model and effort of the session's latest prompt. */
      opening: boolean,
    ): Promise<void> => {
      const { onStoredEvents, signal, isCurrent } = helpers;
      let failures = 0;
      for (;;) {
        if (recovering && !stopRequestedRef.current) {
          await sleep(RELOAD_DELAY_MS, signal);
        }
        // The session detail then includes every prompt that was sent.
        await requestsRef.current;
        let data: SessionDetailResponse;
        try {
          ({ data } = await client.get('/internal/agent/sessions/{sessionId}', {
            path: { sessionId: id },
            signal,
          }));
          failures = 0;
        } catch (error) {
          if (!recovering || isAbortError(error) || ++failures > MAX_RELOAD_FAILURES) {
            throw error;
          }
          continue;
        }
        if (!isCurrent()) {
          return;
        }
        const pending = [...(data.running === null ? [] : [data.running]), ...data.queued];
        if (data.events.length === 0 && pending.length === 0) {
          onMissing();
          return;
        }
        loadingSessionRef.current = false;
        clearState();
        sessionIdRef.current = id;
        setSessionId(id);
        setOpenedTitle(data.title);
        const providerChanged = providerRef.current !== data.provider;
        providerRef.current = data.provider;
        providerChangeRef.current(data.provider);
        if (opening && data.selection !== null) {
          select({
            model: data.selection.model ?? '',
            effort: data.selection.effort ?? selectionRef.current.effort,
          });
        }
        if (opening && data.selection === null && providerChanged) {
          select({ model: '', effort: DEFAULT_EFFORT });
        }
        opening = false;
        onStoredEvents(id, data.events);
        // The stored events end with the running turn's prompt. The queued
        // prompts wait below the composer until their turn starts.
        pendingRef.current = pending.map((prompt) => ({
          messageId: prompt.message_id,
          accepted: Promise.resolve(),
          turn: userTurn(prompt.message_id, promptItems(prompt.text)),
        }));
        commit();
        if (await followPending(id, helpers)) {
          return;
        }
        recovering = true;
      }
    },
    [client, clearState, commit, followPending, select],
  );

  const reset = useCallback(() => {
    loadingSessionRef.current = false;
    abortRef.current?.abort();
    runIdRef.current++;
    clearState();
    sessionIdRef.current = undefined;
    createdSessionRef.current = undefined;
    setSessionId(undefined);
    setOpenedTitle(undefined);
    setStoredSessionId(null);
    setStatus('idle');
  }, [clearState, setStoredSessionId]);

  /**
   * Starts a new conversation. Names the conversation the panel leaves when
   * `title` is given. Its running and queued turns continue.
   */
  const clear = useCallback(
    (title: string | undefined) => {
      const id = sessionIdRef.current;
      reset();
      if (id === undefined || title === undefined) {
        return;
      }
      // The request has no abort signal, as for a prompt. It follows the prompt
      // requests, so the server has accepted the session's prompts before it
      // names the session.
      requestsRef.current
        .then(() =>
          client.post('/internal/agent/sessions/{sessionId}/title', {
            path: { sessionId: id },
            json: { title },
          }),
        )
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          setError(`The conversation was not named: ${reason}`);
        });
    },
    [client, reset],
  );

  const send = useCallback(
    (text: string, { blocks, images, issues }: PromptAttachments = NO_ATTACHMENTS): boolean => {
      if (loadingSessionRef.current) {
        return false;
      }
      const { model, effort } = selectionRef.current;
      const draft = resolveDraft(text, {
        selectedModel: model,
        selectedEffort: supportedEffort(
          modelsRef.current?.find((option) => option.name === model),
          effort,
        ),
      });
      if (!draft) {
        return false;
      }
      if ('clear' in draft) {
        clear(draft.clear.title);
        return true;
      }
      const resolved = draft.turn;
      setError(undefined);
      setLoginRequired(undefined);
      let sessionId = sessionIdRef.current;
      if (sessionId === undefined) {
        sessionId = crypto.randomUUID();
        createdSessionRef.current = sessionId;
        sessionIdRef.current = sessionId;
        setSessionId(sessionId);
      }
      const messageId = crypto.randomUUID();
      const view = currentViewRef.current?.() ?? undefined;
      const turn = userTurn(messageId, [
        ...promptItems(
          resolved.text,
          images.map(({ name, media_type, data }) => ({
            name,
            src: `data:${media_type};base64,${data}`,
          })),
        ),
        ...contextNotes({ images: [], blocks, issues, view: view ?? null }),
      ]);
      const id = sessionId;
      const provider = providerRef.current;
      const post = async () => {
        // The request has no abort signal: a prompt that the user sent is
        // delivered when the panel moves on to another stream or unmounts.
        await client.post('/internal/agent/prompt', {
          // Undefined `thinking` and `effort` are omitted from the request body.
          json: {
            provider,
            session_id: id,
            message_id: messageId,
            new_session: createdSessionRef.current === id,
            text: resolved.text,
            model: resolved.model || undefined,
            effort: resolved.effort,
            current_view: view,
            blocks: blocks.length > 0 ? [...blocks] : undefined,
            images: images.length > 0 ? [...images] : undefined,
            issues: issues.length > 0 ? [...issues] : undefined,
          },
        });
        if (createdSessionRef.current === id) {
          createdSessionRef.current = undefined;
        }
      };
      const accepted = requestsRef.current.then(post);
      requestsRef.current = accepted.catch((error: unknown) => {
        if (sessionIdRef.current === id) {
          setError(error instanceof Error ? error.message : String(error));
        }
      });
      // An earlier stream ended before its turns did. The session is loaded
      // again, because a turn's stream starts at the turn's first event.
      const reload = followingRef.current === null && pendingRef.current.length > 0;
      // A prompt sent while a turn is followed waits in the queue, below the
      // composer, until its turn starts. Otherwise it joins the transcript now.
      if (followingRef.current === null) {
        shownRef.current.add(messageId);
        turnsRef.current.push(turn);
      }
      // The prompt is pending before its request returns, so the stream that
      // follows the earlier prompts continues with this one.
      pendingRef.current.push({ messageId, accepted, turn });
      commit();
      if (followingRef.current !== null) {
        return true;
      }
      runStream(async (helpers) => {
        if (reload || !(await followPending(id, helpers))) {
          await syncSession(id, helpers, () => {}, !reload, false);
        }
      });
      return true;
    },
    [commit, runStream, client, syncSession, followPending, clear, select],
  );

  /** Posts an action that ends the running turn; the session then reloads without delay. */
  const postStop = useCallback(
    (
      path:
        | '/internal/agent/sessions/{sessionId}/stop'
        | '/internal/agent/sessions/{sessionId}/interrupt',
    ) => {
      const id = sessionIdRef.current;
      if (id === undefined) {
        return;
      }
      stopRequestedRef.current = true;
      client.post(path, { path: { sessionId: id } }).catch((error: unknown) => {
        setError(error instanceof Error ? error.message : String(error));
      });
    },
    [client],
  );

  const stop = useCallback(() => postStop('/internal/agent/sessions/{sessionId}/stop'), [postStop]);

  const removeQueued = useCallback(
    (messageId: string) => {
      const id = sessionIdRef.current;
      const index = pendingRef.current.findIndex((prompt) => prompt.messageId === messageId);
      if (id === undefined || index === -1 || shownRef.current.has(messageId)) {
        return;
      }
      pendingRef.current.splice(index, 1);
      commit();
      // The request follows the prompt requests, so the server has the prompt to remove.
      requestsRef.current
        .then(() =>
          client.delete('/internal/agent/sessions/{sessionId}/queue/{messageId}', {
            path: { sessionId: id, messageId },
          }),
        )
        .catch((error: unknown) => {
          setError(error instanceof Error ? error.message : String(error));
        });
    },
    [client, commit],
  );

  const sendNow = useCallback(
    () => postStop('/internal/agent/sessions/{sessionId}/interrupt'),
    [postStop],
  );

  const selectModel = useCallback(
    (model: string) => select({ ...selectionRef.current, model }),
    [select],
  );

  const selectEffort = useCallback(
    (effort: AgentEffortLevel) => select({ ...selectionRef.current, effort }),
    [select],
  );

  const deleteSession = useCallback(() => {
    const id = sessionIdRef.current;
    if (id === undefined) {
      return;
    }
    reset();
    // The request has no abort signal, so it continues if the panel unmounts.
    // It follows earlier prompt requests, ensuring the server accepts each
    // prompt before deleting the session.
    requestsRef.current
      .then(() =>
        client.delete('/internal/agent/sessions/{sessionId}', { path: { sessionId: id } }),
      )
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        setError(`The conversation was not deleted: ${reason}`);
      });
  }, [client, reset]);

  const loadSession = useCallback(
    (id: string, onMissing: () => void) => {
      loadingSessionRef.current = true;
      runStream(async (helpers) => {
        try {
          await syncSession(id, helpers, onMissing, false, true);
        } finally {
          if (helpers.isCurrent()) {
            loadingSessionRef.current = false;
          }
        }
      });
    },
    [runStream, syncSession],
  );

  const openSession = useCallback(
    (id: string) => {
      loadSession(id, () => setError('Session is empty or could not be found.'));
    },
    [loadSession],
  );

  // Save the active session ID for the next visit.
  useEffect(() => {
    if (sessionId) {
      setStoredSessionId(sessionId);
    }
  }, [sessionId, setStoredSessionId]);

  // Restore the saved session once on mount. Clear its ID when it is missing.
  useEffect(() => {
    if (restoredRef.current) {
      return;
    }
    restoredRef.current = true;
    const storedId = restoreSessionIdRef.current;
    if (storedId) {
      loadSession(storedId, () => setStoredSessionId(null));
    }
  }, [loadSession, setStoredSessionId]);

  return {
    turns,
    status,
    title: openedTitle === undefined ? firstUserLine(turns) : splitPromptContext(openedTitle).text,
    sessionId,
    error,
    loginRequired,
    setLoginRequired,
    queued,
    usage: contextTokens === undefined ? undefined : { contextTokens, contextWindow },
    model: selection.model,
    setModel: selectModel,
    setProvider: (provider, model, effort = DEFAULT_EFFORT) => {
      if (sessionIdRef.current !== undefined || loadingSessionRef.current) {
        return;
      }
      providerRef.current = provider;
      modelsRef.current = undefined;
      setLoginRequired(undefined);
      providerChangeRef.current(provider);
      select({ model, effort });
    },
    effort: selection.effort,
    setEffort: selectEffort,
    send,
    openSession,
    stop,
    sendNow,
    removeQueued,
    reset,
    deleteSession,
  };
}

/** Returns the text of the turn's first text item, or an empty string. */
function firstText(turn: AgentSessionTurn): string {
  const text = (item: AgentPanelItem): item is Extract<AgentPanelItem, { kind: 'text' }> =>
    item.kind === 'text';
  return turn.items.find(text)?.text ?? '';
}

/** Returns whether both queues list the same prompts in the same order. */
function sameQueue(left: readonly QueuedPrompt[], right: readonly QueuedPrompt[]): boolean {
  return (
    left.length === right.length &&
    left.every((prompt, index) => prompt.messageId === right[index]?.messageId)
  );
}

function appendItem(turn: AgentSessionTurn, item: AgentPanelItem): void {
  turn.items.push(item);
}

/**
 * Inserts `item` after `tool` and the commands already under that tool call.
 * Returns `false` when no turn holds `tool`.
 */
function insertAfterTool(
  turns: AgentSessionTurn[],
  tool: ToolItemData,
  item: AgentCommandItem,
): boolean {
  for (const turn of turns) {
    const index = turn.items.indexOf(tool);
    if (index !== -1) {
      let end = index + 1;
      while (turn.items[end]?.kind === 'command') {
        end += 1;
      }
      turn.items.splice(end, 0, item);
      return true;
    }
  }
  return false;
}

/** Returns the first line of the first user prompt for the session title. */
function firstUserLine(turns: AgentSessionTurn[]): string | undefined {
  for (const turn of turns) {
    if (turn.role !== 'user') {
      continue;
    }
    for (const item of turn.items) {
      if (item.kind === 'text') {
        return item.text.split('\n', 1)[0];
      }
    }
  }
  return undefined;
}

function summarize(input: unknown): string {
  return typeof input === 'string' ? input : JSON.stringify(input);
}

/** A prompt that the panel sent, or that the session detail reports as running or queued. */
interface PendingPrompt {
  messageId: string;
  /** Settles when the server has answered the prompt request. Rejects when the request failed. */
  accepted: Promise<void>;
  /** The transcript turn for the prompt. It joins the transcript when the prompt's turn starts. */
  turn: AgentSessionTurn;
}

/** Returns the turn ID used to display prompt `messageId`. */
function userTurnId(messageId: string | undefined): string {
  return `u:${messageId}`;
}

/** Returns image, block, issue, and view notes for a prompt. */
function contextNotes({ images, blocks, issues, view }: PromptContext): AgentPanelItem[] {
  const attached = [
    ...images.map((image) => image.name || 'image'),
    ...blocks.map((block) => block.title),
    ...issues.map((issue) => issue.message),
  ];
  return [
    ...(attached.length > 0
      ? [{ kind: 'note' as const, text: `Attached ${attached.join(', ')}` }]
      : []),
    ...(view ? [{ kind: 'note' as const, text: `Viewing ${view.title}` }] : []),
  ];
}

/** Returns the session URL and file name for `ref`. */
function storedImage(sessionId: string, { id, name }: AgentImageRef): AgentSessionImage {
  return { name, src: agentImageURL(sessionId, id) };
}

/** Builds a transcript turn whose ID is based on the turn's first prompt ID. */
function userTurn(messageId: string, items: AgentPanelItem[] = []): AgentSessionTurn {
  return { id: userTurnId(messageId), role: 'user', timestamp: new Date(), items };
}

/**
 * Returns the items for a stored prompt and its context sections. `images`
 * holds the images sent with the prompt. Images for a prompt waiting in the
 * queue are listed in a note until the prompt starts.
 */
function promptItems(stored: string, images: readonly AgentSessionImage[] = []): AgentPanelItem[] {
  const { text, ...context } = splitPromptContext(stored);
  return [
    { kind: 'text', text },
    ...images.map((image) => ({ kind: 'prompt_image' as const, image })),
    ...contextNotes(images.length > 0 ? { ...context, images: [] } : context),
  ];
}

/**
 * Reads one prompt's event stream. Returns `false` if the stream ends before
 * the turn does.
 */
async function followMessage({
  client,
  sessionId,
  messageId,
  onEvent,
  signal,
}: {
  client: APIClient;
  sessionId: string;
  messageId: string;
  onEvent: (event: AgentEvent) => void;
  signal: AbortSignal;
}): Promise<boolean> {
  let ended = false;
  try {
    const { data } = await client.get(
      '/internal/agent/sessions/{sessionId}/messages/{messageId}/events',
      { path: { sessionId, messageId }, signal },
    );
    for await (const event of data) {
      if ('result' in event || 'error' in event) {
        ended = true;
      }
      onEvent(event);
    }
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
  }
  return ended;
}
