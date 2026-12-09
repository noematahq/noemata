import { randomUUID } from 'node:crypto';
import { linkSync, readdirSync, unlinkSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { ConflictError } from '@noemata/tinyschema/oats';
import { DEFAULT_MAX_CONCURRENT_TURNS } from '@noemata/app-config/config/app/agents_config.ts';
import type { AgentEvent, AgentUserPrompt } from '@noemata/specs/api/agent/agent_events.ts';
import type {
  AgentSelection,
  AgentSessionStatus,
  SessionSummary,
  TurnFileVersionsResponse,
} from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentView } from '@noemata/specs/api/agent/agent_view.ts';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type {
  AgentImage,
  AgentImageData,
  AgentImageMediaType,
} from '@noemata/specs/api/agent/agent_image.ts';
import type { AgentIssue } from '@noemata/specs/api/agent/agent_issue.ts';
import { appendPromptContext } from '@noemata/specs/api/agent/agent_prompt_context.ts';
import type { AgentEffortLevel } from '@noemata/specs/model/agent/model_option.ts';
import { onAbort, sleep } from '@noemata/std/abort.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { validateAgentEffort } from './agent_effort.ts';
import { bindSessionProvider, readSessionProvider } from './agent_session_provider.ts';
import { insertAgentCommandEvents, readAgentCommandEvents } from './agent_command_events.ts';
import { insertAgentFileChangeEvents, type TurnFileChanges } from './agent_file_change_events.ts';
import {
  type AgentMessage,
  type AgentTurnMessage,
  lastPrompt,
  listQueuedMessages,
  readTurnMessage,
  serializeTurnMessage,
  turnUserPrompts,
} from './agent_messages.ts';
import { AgentTurnStillRunningError } from './agent_session_errors.ts';
import { AgentTurnFileChanges } from './agent_turn_file_changes.ts';
import {
  agentCreatedFile,
  agentImageFile,
  agentImagesDir,
  agentPendingTitleFile,
  agentQueueDir,
  agentQueuedMessageFile,
  agentSessionDir,
  type AgentTurnFiles,
  type AgentTurnState,
  agentTurnFiles,
  exists,
  findAgentImageFile,
  isMissingFileError,
  isProcessAlive,
  latestAgentTurn,
  listAgentSessionIds,
  readEndedTurnState,
  readOptionalFile,
  readTurnEvents,
  runningTurnPID,
} from './agent_session_files.ts';
import { followAgentTurn, spawnAgentTurn, stopAgentTurnProcess } from './agent_turn_process.ts';
import { agentTurnAdapters } from './agent_turn_adapters.ts';
import type { AgentTurnAdapter } from './agent_turn_adapter.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';
import { TurnCommandWriter } from './turn_command_writer.ts';

export interface AgentPrompt {
  sessionId: string;
  /** The panel's UUID for the prompt. */
  messageId: string;
  /** Whether the panel created `sessionId`. */
  newSession: boolean;
  /** The user's prompt. */
  text: string;
  /** Model ID for the turn. Omit to use the agent default. */
  model?: string;
  /** Extended thinking for this turn; omit for the agent's default. */
  thinking?: boolean;
  /** Reasoning effort for this turn; omit for the agent's default. */
  effort?: AgentEffortLevel;
  /** What the user has open in the app; omit when no view is open. */
  currentView?: AgentView;
  /** Blocks the user attached to the prompt; omit when none. */
  blocks?: AgentBlock[];
  /** Images the user attached to the prompt; omit when none. */
  images?: AgentImageData[];
  /** Validation findings the user attached to the prompt; omit when none. */
  issues?: AgentIssue[];
}

/** A session's status and prompts with pending turns. */
export interface AgentSessionState {
  status: AgentSessionStatus;
  /** The prompts of the running turn, or `null` when no turn runs. */
  running: AgentTurnMessage | null;
  /** The messages that wait for a turn, oldest first. */
  queued: AgentMessage[];
}

/**
 * How long a process that was confirmed by its start time is checked by its PID
 * alone. The status poll and the queue loop check a running turn more often
 * than this, so they compare the start time once. The operating system does not
 * give a PID to a new process this soon after the previous one ended.
 */
const CONFIRMED_PROCESS_VALID_MS = 10_000;

/** Delay between queue checks. */
const QUEUE_POLL_INTERVAL_MS = 500;

const EMPTY_SET: ReadonlySet<string> = new Set();
/** Interval between checks for new command activity in a followed turn. */
const COMMAND_POLL_INTERVAL_MS = 250;

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

/** How long a deletion waits for a stopped turn's process to end. */
const STOP_WAIT_MS = 10_000;

/** How often a deletion checks whether the stopped turn's process has ended. */
const STOP_POLL_MS = 50;

/** Manages per-session message queues and detached agent turns. */
export class AgentSessions {
  readonly #projectDir: string;
  readonly #logger: Logger;
  /** Final turn states, keyed by events file. */
  readonly #endedTurns = new Map<string, AgentTurnState>();
  /** The context events of ended turns, keyed by events file. */
  readonly #endedContext = new Map<string, AgentEvent[]>();
  /** The running turns whose process was confirmed by its start time, by events file. */
  readonly #confirmedTurns = new Map<string, { pid: number; checkedAt: number }>();
  /** The turn index of each message that has a turn, by session directory. */
  readonly #turnIndexes = new Map<string, TurnIndex>();
  /** Session directories for which the agent has a stored session. */
  readonly #storedSessions = new Set<string>();
  /** Agent configuration used to start queued messages. */
  #agents: EnabledAgent[];
  readonly #workerFilename: URL;
  readonly #heldSessionIds: (provider: AgentProviderId) => Promise<Set<string>>;
  /** Serializes calls to `#startQueuedMessagesNow`. */
  #starting: Promise<boolean> = Promise.resolve(false);
  /** Controller for the queue loop, if it is running. */
  #queueLoop: AbortController | undefined;
  /** Queue timestamp assigned to the last accepted message. */
  #lastQueuedAt = 0;
  #closed = false;
  readonly #turnFiles: AgentTurnFileChanges;

  /**
   * @param options.agents Providers enabled for this workspace.
   * @param options.draftPaths Lists draft file paths relative to `projectDir`.
   */
  constructor(options: {
    projectDir: string;
    logger: Logger;
    agents: EnabledAgent[];
    workerFilename: URL;
    draftPaths: (signal: AbortSignal) => Promise<string[]>;
    /**
     * Returns the IDs of the provider's sessions that an interactive process
     * outside Noemata holds, such as a Claude Desktop tab or a terminal.
     */
    heldSessionIds: (provider: AgentProviderId) => Promise<Set<string>>;
  }) {
    this.#projectDir = options.projectDir;
    this.#logger = options.logger;
    this.#agents = options.agents;
    this.#workerFilename = options.workerFilename;
    this.#heldSessionIds = options.heldSessionIds;
    this.#turnFiles = new AgentTurnFileChanges(options);
  }

  /** Starts queued messages and checks for newly available turn slots. */
  restore(): void {
    this.#startQueueLoop();
  }

  /**
   * Stops starting turns. Messages that no turn has claimed stay queued for
   * the next {@link restore}. Resolves when the start in progress has
   * finished, so a turn that has claimed its messages has started its process
   * or recorded a launch error.
   */
  async close(): Promise<void> {
    this.#closed = true;
    this.#queueLoop?.abort();
    this.#turnFiles.close();
    await this.#starting.then(
      () => {},
      () => {},
    );
  }

  async #adapter(sessionDir: string): Promise<AgentTurnAdapter> {
    return agentTurnAdapters[await readSessionProvider(sessionDir)];
  }

  provider(sessionId: string): Promise<AgentProviderId> {
    return readSessionProvider(agentSessionDir(this.#projectDir, sessionId));
  }

  async #turnState(turn: AgentTurnFiles): Promise<AgentTurnState> {
    const ended = this.#endedTurns.get(turn.events);
    if (ended !== undefined) {
      return ended;
    }
    if (await this.#isRunning(turn)) {
      return 'running';
    }
    const state = await readEndedTurnState(
      turn,
      (await this.#adapter(dirname(turn.events))).parseLine,
    );
    this.#endedTurns.set(turn.events, state);
    this.#turnFiles.recordEnd(turn);
    return state;
  }

  /**
   * Whether the turn's process is alive. The process is confirmed by its start
   * time, and then by its PID alone while checks follow each other within
   * {@link CONFIRMED_PROCESS_VALID_MS}.
   */
  async #isRunning(turn: AgentTurnFiles): Promise<boolean> {
    const now = Date.now();
    const confirmed = this.#confirmedTurns.get(turn.events);
    if (confirmed !== undefined && now - confirmed.checkedAt < CONFIRMED_PROCESS_VALID_MS) {
      if (isProcessAlive(confirmed.pid)) {
        confirmed.checkedAt = now;
        return true;
      }
      this.#confirmedTurns.delete(turn.events);
      return false;
    }
    const pid = await runningTurnPID(turn);
    if (pid === null) {
      this.#confirmedTurns.delete(turn.events);
      return false;
    }
    this.#confirmedTurns.set(turn.events, { pid, checkedAt: now });
    return true;
  }

  /** Returns the session turn index after indexing new turns. */
  async #turnIndex(sessionDir: string): Promise<TurnIndex> {
    const known = this.#turnIndexes.get(sessionDir) ?? {
      scanned: 0,
      byMessage: new Map(),
      prompts: new Map(),
    };
    this.#turnIndexes.set(sessionDir, known);
    const latest = await latestAgentTurn(sessionDir);
    const indexes = Array.from(
      { length: Math.max(0, (latest?.index ?? 0) - known.scanned) },
      (_, offset) => known.scanned + offset + 1,
    );
    const messages = await Promise.all(
      indexes.map((index) => readTurnMessage(agentTurnFiles(sessionDir, index))),
    );
    indexes.forEach((index, position) => {
      const message = messages[position];
      if (message) {
        for (const prompt of message.prompts) {
          known.byMessage.set(prompt.message_id, index);
        }
        known.prompts.set(message.prompts[0].message_id, turnUserPrompts(message));
      }
    });
    known.scanned = Math.max(known.scanned, latest?.index ?? 0);
    return known;
  }

  /** Returns the turn of `messageId`, or null when the message has no turn. */
  async #findTurn(sessionDir: string, messageId: string): Promise<AgentTurnFiles | null> {
    const index = (await this.#turnIndex(sessionDir)).byMessage.get(messageId);
    return index === undefined ? null : agentTurnFiles(sessionDir, index);
  }

  /** Returns whether the provider has stored a session in this directory. */
  async #hasStoredSession(sessionDir: string): Promise<boolean> {
    if (this.#storedSessions.has(sessionDir)) {
      return true;
    }
    const stored = await (await this.#adapter(sessionDir)).hasStoredSession(sessionDir);
    if (stored) {
      this.#storedSessions.add(sessionDir);
    }
    return stored;
  }

  /**
   * Starts queued messages as turn slots become free. Stops when the queue is
   * empty or the server closes.
   */
  #startQueueLoop(): void {
    if (this.#queueLoop !== undefined || this.#closed) {
      return;
    }
    const loop = new AbortController();
    this.#queueLoop = loop;
    void (async () => {
      try {
        while (!loop.signal.aborted && (await this.#startQueuedMessages())) {
          await sleep(QUEUE_POLL_INTERVAL_MS, loop.signal);
        }
      } catch (error) {
        if (!loop.signal.aborted) {
          this.#logger.error('The agent message queue stopped', { error });
        }
      } finally {
        this.#queueLoop = undefined;
      }
    })();
  }

  /**
   * Starts queued messages while turn slots are free. A session's queued
   * messages start as one turn. Returns `true` when messages remain queued.
   */
  #startQueuedMessages(): Promise<boolean> {
    const next = this.#starting.then(
      () => this.#startQueuedMessagesNow(),
      () => this.#startQueuedMessagesNow(),
    );
    this.#starting = next;
    return next;
  }

  async #startQueuedMessagesNow(): Promise<boolean> {
    if (this.#agents.length === 0 || this.#closed) {
      return false;
    }
    const [sessionIds, held] = await Promise.all([
      listAgentSessionIds(this.#projectDir),
      this.#heldByProvider(),
    ]);
    const sessions = await Promise.all(
      sessionIds.map(async (sessionId) => {
        const provider = await this.provider(sessionId);
        const session = await this.#session(sessionId, held.get(provider) ?? EMPTY_SET);
        return { sessionId, provider, ...session };
      }),
    );
    const running = new Set(
      sessions.filter(({ status }) => status === 'running').map(({ sessionId }) => sessionId),
    );
    const waiting = sessions
      .flatMap(({ sessionId, provider, queued }) =>
        queued[0] ? [{ sessionId, provider, queued, next: queued[0] }] : [],
      )
      .sort((a, b) => a.next.queued_at - b.next.queued_at);

    let remaining = false;
    for (const { sessionId, provider, queued } of waiting) {
      // A session runs one turn at a time.
      const agent = this.#agents.find((candidate) => candidate.provider === provider);
      if (!agent) {
        continue;
      }
      const limit = agent.config.max_concurrent_turns ?? DEFAULT_MAX_CONCURRENT_TURNS;
      const active = sessions.filter(
        (session) => session.provider === provider && running.has(session.sessionId),
      ).length;
      // A held session keeps its prompts until the holding process releases it.
      if (active >= limit || running.has(sessionId) || held.get(provider)?.has(sessionId)) {
        remaining = true;
        continue;
      }
      if (this.#closed) {
        return true;
      }
      if (await this.#startSessionQueue(agent, sessionId, queued)) {
        running.add(sessionId);
      }
    }
    return remaining;
  }

  /**
   * Claims the session's queued messages and starts one turn that answers all
   * of them. Returns `false` if the first message was removed or the launch
   * failed. After {@link close} it claims nothing, so the messages stay
   * queued. The turn uses the model, thinking, and effort of the last message.
   */
  async #startSessionQueue(
    agent: EnabledAgent,
    sessionId: string,
    queued: AgentMessage[],
  ): Promise<boolean> {
    const [first, ...rest] = queued;
    if (first === undefined) {
      return false;
    }
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    const queuedFile = agentQueuedMessageFile(sessionDir, first.message_id);
    const previous = await latestAgentTurn(sessionDir);
    const turn = agentTurnFiles(sessionDir, (previous?.index ?? 0) + 1);
    const claimFirst = (): boolean => {
      // A missing queue file means the prompt was removed. An existing turn
      // message file means another server claimed this turn index.
      try {
        linkSync(queuedFile, turn.message);
      } catch (error) {
        if (isMissingFileError(error) || hasErrorCode(error, 'EEXIST')) {
          return false;
        }
        throw error;
      }
      unlinkSync(queuedFile);
      return true;
    };
    // Removes the queue file of a later message. Returns `false` when the
    // message was removed from the queue.
    const claimLater = (message: AgentMessage): boolean => {
      try {
        unlinkSync(agentQueuedMessageFile(sessionDir, message.message_id));
        return true;
      } catch (error) {
        if (isMissingFileError(error)) {
          return false;
        }
        throw error;
      }
    };
    const selected = rest.at(-1) ?? first;
    const recordLaunchError = async (error: unknown): Promise<void> => {
      const text = error instanceof Error ? error.message : String(error);
      await appendFile(turn.events, `${text.replaceAll('\n', ' ')}\n`);
    };
    // Image reads have no side effect, so a removed message wastes only its read.
    const prepare = async () =>
      Promise.all([
        agentTurnAdapters[agent.provider].command(agent, {
          sessionId,
          sessionDir,
          workerFilename: this.#workerFilename,
          resume: await this.#hasStoredSession(sessionDir),
          model: selected.model,
          thinking: selected.thinking,
          effort: selected.effort,
        }),
        this.#turnFiles.snapshotStart(),
        Promise.all(queued.map((message) => readStoredImages(message.images ?? []))),
      ]);
    let prepared: Awaited<ReturnType<typeof prepare>>;
    try {
      prepared = await prepare();
    } catch (error) {
      if (this.#closed) {
        return false;
      }
      this.#logger.error('An agent turn did not start', { error });
      // Record a launch error for the message's turn.
      if (claimFirst()) {
        await recordLaunchError(error);
      }
      return false;
    }
    const [command, startTree, images] = prepared;
    // Claim the messages before starting their process.
    if (this.#closed || !claimFirst()) {
      return false;
    }
    try {
      const prompts: AgentTurnMessage['prompts'] = [first, ...rest.filter(claimLater)];
      await Promise.all([
        writeFile(turn.message, serializeTurnMessage(prompts)),
        writeFile(
          turn.input,
          agentTurnAdapters[agent.provider].input(
            sessionId,
            first.message_id,
            prompts.map((message) => ({
              text: message.text,
              images: images[queued.indexOf(message)]!,
            })),
          ),
        ),
      ]);
      this.#turnFiles.recordStart(turn, startTree);
      await spawnAgentTurn(command, turn);
      return true;
    } catch (error) {
      this.#logger.error('An agent turn did not start', { error });
      await recordLaunchError(error);
      return false;
    }
  }

  /**
   * Accepts a prompt. Starts its turn when a slot is free and earlier prompts
   * in the session have finished. Ignores a message ID already queued or used
   * by a turn.
   */
  async submit(agent: EnabledAgent, prompt: AgentPrompt): Promise<void> {
    if ((await this.accept(agent, prompt, null)) && (await this.#startQueuedMessages())) {
      this.#startQueueLoop();
    }
  }

  /**
   * Starts queued messages without waiting for their turns to start. Does
   * nothing after {@link close}; {@link restore} starts the messages next time.
   */
  startQueued(): void {
    if (this.#closed) {
      return;
    }
    void this.#startQueuedMessages().then(
      (remaining) => {
        if (remaining) {
          this.#startQueueLoop();
        }
      },
      (error: unknown) => {
        this.#logger.error('Queued agent messages did not start', { error });
      },
    );
  }

  /**
   * Queues a prompt and resolves when its queue file is written, without
   * starting a turn. Returns `false` for a message ID already queued or used
   * by a turn.
   *
   * @param signal Rejects the call with its reason when it aborts before the
   *   queue file is written. `null` for a caller that cannot cancel.
   */
  async accept(
    agent: EnabledAgent,
    prompt: AgentPrompt,
    signal: AbortSignal | null,
  ): Promise<boolean> {
    signal?.throwIfAborted();
    const defaultEffort = agent.config.default_effort;
    const configuredModel = agent.config.models?.find((model) => model.name === prompt.model);
    const effort =
      prompt.effort ??
      (defaultEffort && (!configuredModel || configuredModel.effort_levels?.includes(defaultEffort))
        ? defaultEffort
        : undefined);
    validateAgentEffort(agent, prompt.model, effort);
    this.#agents = [
      ...this.#agents.filter((candidate) => candidate.provider !== agent.provider),
      agent,
    ];
    const sessionDir = agentSessionDir(this.#projectDir, prompt.sessionId);
    if (!prompt.newSession && (await this.provider(prompt.sessionId)) !== agent.provider) {
      throw new ConflictError('A conversation cannot change its agent provider');
    }
    // A turn appended while another process holds the session is invisible to that process.
    if ((await this.#heldSessionIds(agent.provider)).has(prompt.sessionId)) {
      throw new ConflictError(
        'The conversation is open in Claude Desktop or a terminal. Continue it there, or close it there first.',
      );
    }
    signal?.throwIfAborted();
    await bindSessionProvider(sessionDir, agent.provider);
    await mkdir(agentQueueDir(sessionDir), { recursive: true });
    if (prompt.newSession) {
      await writeFile(agentCreatedFile(sessionDir), '', { flag: 'a' });
    }
    if ((await this.#findTurn(sessionDir, prompt.messageId)) !== null) {
      return false;
    }
    const images = await storeImages(sessionDir, prompt.images ?? []);
    this.#lastQueuedAt = Math.max(Date.now(), this.#lastQueuedAt + 1);
    const message: AgentMessage = {
      message_id: prompt.messageId,
      text: appendPromptContext(prompt.text, {
        images,
        blocks: prompt.blocks ?? [],
        issues: prompt.issues ?? [],
        view: prompt.currentView ?? null,
      }),
      model: prompt.model,
      thinking: prompt.thinking,
      effort,
      images: images.length > 0 ? images : undefined,
      queued_at: this.#lastQueuedAt,
    };
    signal?.throwIfAborted();
    try {
      // `wx` fails when the message is already queued.
      await writeFile(
        agentQueuedMessageFile(sessionDir, prompt.messageId),
        JSON.stringify(message),
        { flag: 'wx' },
      );
    } catch (error) {
      if (hasErrorCode(error, 'EEXIST')) {
        return false;
      }
      throw error;
    }
    return true;
  }

  /** Returns the session status, running prompt, and queued prompts. */
  async session(sessionId: string): Promise<AgentSessionState> {
    const held = await this.#heldSessionIds(await this.provider(sessionId));
    return this.#session(sessionId, held);
  }

  /** Returns the held session IDs of each configured provider. */
  async #heldByProvider(): Promise<Map<AgentProviderId, Set<string>>> {
    return new Map(
      await Promise.all(
        this.#agents.map(
          async ({ provider }) => [provider, await this.#heldSessionIds(provider)] as const,
        ),
      ),
    );
  }

  /** @param held The IDs that another process holds, from the session's provider. */
  async #session(sessionId: string, held: ReadonlySet<string>): Promise<AgentSessionState> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    const [queued, turn] = await Promise.all([
      listQueuedMessages(sessionDir),
      latestAgentTurn(sessionDir),
    ]);
    const state = turn === null ? null : await this.#turnState(turn);
    if (turn !== null && state === 'running') {
      return { status: 'running', running: await readTurnMessage(turn), queued };
    }
    if (queued.length > 0) {
      return { status: 'queued', running: null, queued };
    }
    // Another process holding the session is the actionable state, before an earlier interrupted turn.
    if (held.has(sessionId)) {
      return { status: 'external', running: null, queued };
    }
    return { status: state === 'interrupted' ? 'interrupted' : 'idle', running: null, queued };
  }

  /**
   * Returns the model and effort saved with the latest prompt, or null when
   * the session has no prompt.
   */
  async selection(sessionId: string): Promise<AgentSelection | null> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    const [queued, turn] = await Promise.all([
      listQueuedMessages(sessionDir),
      latestAgentTurn(sessionDir),
    ]);
    const selected = ({ model, effort }: AgentMessage): AgentSelection => ({
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    });
    const queuedMessage = queued.at(-1);
    if (queuedMessage) {
      return selected(queuedMessage);
    }
    // Check turn messages from newest to oldest after queued prompts.
    for (let index = turn?.index ?? 0; index > 0; index--) {
      const message = await readTurnMessage(agentTurnFiles(sessionDir, index));
      if (message !== null) {
        return selected(lastPrompt(message));
      }
    }
    return null;
  }

  /**
   * Returns non-idle session statuses keyed by session ID, including sessions
   * that another process holds and that have no directory here.
   */
  async statuses(): Promise<Record<string, AgentSessionStatus>> {
    const [sessionIds, held] = await Promise.all([
      listAgentSessionIds(this.#projectDir),
      this.#heldByProvider(),
    ]);
    const statuses: Record<string, AgentSessionStatus> = {};
    for (const ids of held.values()) {
      for (const sessionId of ids) {
        statuses[sessionId] = 'external';
      }
    }
    const sessions = await Promise.all(
      sessionIds.map(async (sessionId) => {
        const provider = await this.provider(sessionId);
        return this.#session(sessionId, held.get(provider) ?? EMPTY_SET);
      }),
    );
    sessionIds.forEach((sessionId, index) => {
      const status = sessions[index]!.status;
      if (status === 'idle') {
        delete statuses[sessionId];
      } else {
        statuses[sessionId] = status;
      }
    });
    return statuses;
  }

  /**
   * Stores a title for a session whose transcript the agent has not written
   * yet. Does nothing for a session without a directory.
   */
  async keepTitle(sessionId: string, title: string): Promise<void> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    try {
      await writeFile(agentPendingTitleFile(sessionDir), title);
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw error;
      }
    }
  }

  /** Returns the titles stored by {@link keepTitle}, by session ID. */
  async pendingTitles(): Promise<Map<string, string>> {
    const sessionIds = await listAgentSessionIds(this.#projectDir);
    const titles = await Promise.all(sessionIds.map((sessionId) => this.pendingTitle(sessionId)));
    return new Map(
      sessionIds.flatMap((sessionId, index) => {
        const title = titles[index];
        return title ? [[sessionId, title] as const] : [];
      }),
    );
  }

  /** Returns the title stored by {@link keepTitle}, or `null`. */
  pendingTitle(sessionId: string): Promise<string | null> {
    return readOptionalFile(agentPendingTitleFile(agentSessionDir(this.#projectDir, sessionId)));
  }

  /** Removes the title stored by {@link keepTitle}. */
  async dropPendingTitle(sessionId: string): Promise<void> {
    await rm(agentPendingTitleFile(agentSessionDir(this.#projectDir, sessionId)), { force: true });
  }

  /** Returns sessions with queued prompts, newest first. */
  async queuedSessions(): Promise<SessionSummary[]> {
    const sessionIds = await listAgentSessionIds(this.#projectDir);
    const [providers, queues] = await Promise.all([
      Promise.all(sessionIds.map((id) => this.provider(id))),
      Promise.all(
        sessionIds.map((sessionId) =>
          listQueuedMessages(agentSessionDir(this.#projectDir, sessionId)),
        ),
      ),
    ]);
    return sessionIds
      .flatMap((sessionId, index) => {
        const first = queues[index]![0];
        return first === undefined
          ? []
          : [
              {
                provider: providers[index]!,
                id: sessionId,
                title: first.text.split('\n', 1)[0] || 'Untitled',
                last_modified: first.queued_at,
              },
            ];
      })
      .sort((a, b) => b.last_modified - a.last_modified);
  }

  /**
   * Stops the session's running turn and removes its queued messages. Returns
   * `false` when the session has neither.
   */
  async stop(sessionId: string): Promise<boolean> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    const removed = removeQueuedMessages(sessionDir);
    return (await this.#stopRunningTurn(sessionDir)) || removed > 0;
  }

  /** Removes one queued message. Returns `false` when the message is not in the queue. */
  async removeQueued(sessionId: string, messageId: string): Promise<boolean> {
    const file = agentQueuedMessageFile(agentSessionDir(this.#projectDir, sessionId), messageId);
    try {
      await rm(file);
      return true;
    } catch (error) {
      if (isMissingFileError(error)) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Stops the session's running turn and keeps its queued messages. Returns
   * `false` when no turn runs.
   */
  interrupt(sessionId: string): Promise<boolean> {
    return this.#stopRunningTurn(agentSessionDir(this.#projectDir, sessionId));
  }

  /** Marks the latest turn as stopped and signals its process. Returns `false` when no turn runs. */
  async #stopRunningTurn(sessionDir: string): Promise<boolean> {
    const turn = await latestAgentTurn(sessionDir);
    const pid = turn === null ? null : await runningTurnPID(turn);
    if (turn === null || pid === null) {
      return false;
    }
    await writeFile(turn.stopped, '');
    stopAgentTurnProcess(pid);
    return true;
  }

  /**
   * Stops the running turn, removes queued messages, and deletes the local
   * session files after deleting the provider transcript.
   *
   * @throws {AgentTurnStillRunningError} when the turn's process has not ended
   *   after {@link STOP_WAIT_MS}. The queued messages have already been removed.
   */
  async delete(
    sessionId: string,
    signal: AbortSignal,
    deleteTranscript: () => Promise<void>,
  ): Promise<void> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    await this.stop(sessionId);
    const turn = await latestAgentTurn(sessionDir);
    if (turn !== null) {
      // Wait until the process stops writing to its files and transcript.
      const deadline = Date.now() + STOP_WAIT_MS;
      while ((await runningTurnPID(turn)) !== null) {
        if (Date.now() > deadline) {
          throw new AgentTurnStillRunningError(sessionId);
        }
        await sleep(STOP_POLL_MS, signal);
      }
    }
    await deleteTranscript();
    await rm(sessionDir, { recursive: true, force: true });
    for (const turns of [this.#endedTurns, this.#confirmedTurns, this.#endedContext]) {
      for (const eventsFile of turns.keys()) {
        if (dirname(eventsFile) === sessionDir) {
          turns.delete(eventsFile);
        }
      }
    }
    this.#turnFiles.forgetSession(sessionDir);
    this.#turnIndexes.delete(sessionDir);
    this.#storedSessions.delete(sessionDir);
  }

  /**
   * Restores each turn's prompt IDs and images in its first user event, then
   * adds command events and file changes. File changes follow their turn's
   * last event. Context events follow the latest ended turn that reported any.
   */
  async withActivity(sessionId: string, events: readonly AgentEvent[]): Promise<AgentEvent[]> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    const adapter = await this.#adapter(sessionDir);
    const [commands, fileChanges, { prompts }, context] = await Promise.all([
      readAgentCommandEvents(sessionDir, null, adapter.parseLine),
      this.#fileChanges(sessionDir),
      this.#turnIndex(sessionDir),
      this.#latestContext(sessionDir, adapter),
    ]);
    return [
      ...insertAgentFileChangeEvents(
        insertAgentCommandEvents(withTurnPrompts(events, prompts), commands),
        fileChanges,
      ),
      ...context,
    ];
  }

  /**
   * Returns the last usage event and the last context window event of the
   * latest ended turn that reported either. An ended turn's output is read once.
   */
  async #latestContext(sessionDir: string, adapter: AgentTurnAdapter): Promise<AgentEvent[]> {
    const latest = await latestAgentTurn(sessionDir);
    for (let index = latest?.index ?? 0; index > 0; index--) {
      const turn = agentTurnFiles(sessionDir, index);
      if ((await this.#turnState(turn)) === 'running') {
        continue;
      }
      let context = this.#endedContext.get(turn.events);
      if (context === undefined) {
        const events = await readTurnEvents(turn, adapter.parseLine);
        context = [
          ...events.filter((event) => 'usage' in event).slice(-1),
          ...events.filter((event) => 'context_window' in event).slice(-1),
        ];
        this.#endedContext.set(turn.events, context);
      }
      if (context.length > 0) {
        return context;
      }
    }
    return [];
  }

  /** Returns the stored image file for `imageId`, or `null` when no image matches. */
  image(
    sessionId: string,
    imageId: string,
  ): Promise<{ path: string; media_type: AgentImageMediaType } | null> {
    return findAgentImageFile(agentSessionDir(this.#projectDir, sessionId), imageId);
  }

  /** Returns the file changes of the session's ended turns, in turn order. */
  async #fileChanges(sessionDir: string): Promise<TurnFileChanges[]> {
    const latest = await latestAgentTurn(sessionDir);
    const turns = Array.from({ length: latest?.index ?? 0 }, (_, offset) =>
      agentTurnFiles(sessionDir, offset + 1),
    );
    const changes = await Promise.all(
      turns.map(async (turn): Promise<TurnFileChanges[]> => {
        if ((await this.#turnState(turn)) === 'running') {
          return [];
        }
        const event = await this.#turnFiles.changes(turn);
        // Most turns change no file, and their message is not read.
        if (event === null) {
          return [];
        }
        const message = await readTurnMessage(turn);
        return message === null ? [] : [{ message_id: message.prompts[0].message_id, event }];
      }),
    );
    return changes.flat();
  }

  /**
   * Returns the text of a draft file at the start and at the end of an ended
   * turn. A version is `null` when the snapshot has no file at `path`. Returns
   * `null` when the turn is running or has no start snapshot.
   */
  async fileVersions(
    sessionId: string,
    turnIndex: number,
    path: string,
    signal: AbortSignal,
  ): Promise<TurnFileVersionsResponse | null> {
    const turn = agentTurnFiles(agentSessionDir(this.#projectDir, sessionId), turnIndex);
    // The state is read for a turn that exists, because `#turnState` keeps an ended state.
    if (!(await exists(turn.before)) || (await this.#turnState(turn)) === 'running') {
      return null;
    }
    return this.#turnFiles.versions(turn, path, signal);
  }

  /**
   * Streams the events of a message's turn until the turn ends or `signal`
   * aborts. For a queued message, the events start when its turn starts.
   * Writes nothing when the message was removed before its turn started.
   */
  async follow(
    sessionId: string,
    messageId: string,
    signal: AbortSignal,
    write: (event: AgentEvent) => void,
  ): Promise<void> {
    const sessionDir = agentSessionDir(this.#projectDir, sessionId);
    const turn = await this.#turnToFollow(sessionDir, messageId, signal);
    if (turn === null) {
      return;
    }
    const [adapter, message] = await Promise.all([
      this.#adapter(sessionDir),
      readTurnMessage(turn),
    ]);
    if (message !== null) {
      write({ user: { prompts: turnUserPrompts(message) } });
    }
    const commands = new TurnCommandWriter(sessionDir, turn.index, adapter.parseLine, write);
    const writeLineEvent = (event: AgentEvent): void => {
      write(event);
      commands.wrote(event);
    };
    let lastOutput = '';
    // Ends the wait between command checks when the turn's output ends.
    const linesEnded = new AbortController();
    const stopListening = onAbort(signal, () => linesEnded.abort());
    const followLines = async () => {
      try {
        for await (const line of followAgentTurn(turn, signal)) {
          const events = adapter.parseLine(line);
          if (events.length === 0 && line.trim() && !line.startsWith('{')) {
            lastOutput = line.trim();
          }
          events.forEach(writeLineEvent);
        }
      } finally {
        linesEnded.abort();
      }
    };
    const followCommands = async () => {
      while (!linesEnded.signal.aborted) {
        await commands.write();
        await sleep(COMMAND_POLL_INTERVAL_MS, linesEnded.signal).catch(() => {});
      }
      if (!signal.aborted) {
        await commands.write();
      }
    };
    try {
      await Promise.all([followLines(), followCommands()]);
    } finally {
      stopListening();
    }
    if (signal.aborted) {
      return;
    }
    const state = await this.#turnState(turn);
    if (state !== 'running') {
      const changes = await this.#turnFiles.changes(turn).catch(() => null);
      if (changes !== null) {
        write(changes);
      }
    }
    if (state === 'interrupted') {
      write({
        error: {
          message: lastOutput
            ? `The turn ended without a result: ${lastOutput}`
            : 'The turn ended without a result.',
        },
      });
    }
  }

  /**
   * Returns the turn of a message, waiting while the message is queued.
   * Returns `null` when the message is unknown, was removed from the queue, or
   * `signal` aborts.
   */
  async #turnToFollow(
    sessionDir: string,
    messageId: string,
    signal: AbortSignal,
  ): Promise<AgentTurnFiles | null> {
    const queuedFile = agentQueuedMessageFile(sessionDir, messageId);
    for (;;) {
      const queued = await exists(queuedFile);
      // The lookup follows the queue check, because a message leaves the queue
      // when its turn exists.
      const turn = await this.#findTurn(sessionDir, messageId);
      if (turn !== null || !queued) {
        return turn;
      }
      try {
        await sleep(QUEUE_POLL_INTERVAL_MS, signal);
      } catch {
        return null;
      }
    }
  }
}

/** Removes queued messages from the session and returns the number removed. */
export function removeQueuedMessages(sessionDir: string): number {
  const queueDir = agentQueueDir(sessionDir);
  let names: string[];
  try {
    names = readdirSync(queueDir);
  } catch (error) {
    if (isMissingFileError(error)) {
      return 0;
    }
    throw error;
  }
  for (const name of names) {
    unlinkSync(join(queueDir, name));
  }
  return names.length;
}

/** Writes a prompt's images into the session directory and returns where each one is. */
async function storeImages(
  sessionDir: string,
  images: readonly AgentImageData[],
): Promise<AgentImage[]> {
  if (images.length === 0) {
    return [];
  }
  await mkdir(agentImagesDir(sessionDir), { recursive: true });
  return await Promise.all(
    images.map(async ({ name, media_type, data }) => {
      const path = resolve(agentImageFile(sessionDir, randomUUID(), media_type));
      await writeFile(path, Buffer.from(data, 'base64'));
      return { name, media_type, path };
    }),
  );
}

/** Reads a prompt's stored images back as the content the agent receives. */
async function readStoredImages(images: readonly AgentImage[]): Promise<AgentImageData[]> {
  return await Promise.all(
    images.map(async ({ name, media_type, path }) => ({
      name,
      media_type,
      data: (await readFile(path)).toString('base64'),
    })),
  );
}

/** Index of turns read from a session. */
interface TurnIndex {
  /** Highest turn index read. */
  scanned: number;
  /** Turn index by message ID. */
  byMessage: Map<string, number>;
  /** Each turn's prompts, indexed by the turn's first message ID. */
  prompts: Map<string, AgentUserPrompt[]>;
}

/**
 * Replaces the first user event of each turn with its stored prompts. Provider
 * history can combine prompts under the first prompt's ID and omit image references.
 */
function withTurnPrompts(
  events: readonly AgentEvent[],
  prompts: ReadonlyMap<string, AgentUserPrompt[]>,
): AgentEvent[] {
  const replaced = new Set<string>();
  return events.map((event) => {
    const id = 'user' in event ? event.user.prompts[0]?.message_id : undefined;
    const stored = id === undefined ? undefined : prompts.get(id);
    if (id === undefined || stored === undefined || replaced.has(id)) {
      return event;
    }
    replaced.add(id);
    return { user: { prompts: stored } };
  });
}
