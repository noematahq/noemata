import { ts, type Schema } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { agentProviderIdSchema, type AgentProviderId } from '../../model/agent/agent_provider.ts';
import {
  agentDefaultModelSchema,
  agentEffortLevelSchema,
  agentModelOptionSchema,
  type AgentEffortLevel,
  type AgentModels,
} from '../../model/agent/model_option.ts';
import { defaultErrorResponses } from '../common/errors.ts';
import { agentBlockSchema, type AgentBlock } from './agent_block.ts';
import type { AgentEvent, AgentLoginRequired } from './agent_events.ts';
import { agentImageDataSchema, type AgentImageData } from './agent_image.ts';
import { agentIssueSchema, type AgentIssue } from './agent_issue.ts';
import { agentViewSchema, type AgentView } from './agent_view.ts';

/** HTTP API for agent prompts, sessions, model options, and turn events. */

export interface PromptRequest {
  provider: AgentProviderId;
  /** UUID of the agent session. The panel creates it for a new session. */
  session_id: string;
  /** The panel's UUID for the prompt. The agent stores the prompt under this ID. */
  message_id: string;
  /** Whether the panel created `session_id`. */
  new_session: boolean;
  /** User prompt text. */
  text: string;
  /** Model ID for the turn. Omit to use the agent default. */
  model?: string;
  /** Whether to enable extended thinking. Omit to use the agent default. */
  thinking?: boolean;
  /** Reasoning effort for the turn. Omit to use the agent default. */
  effort?: AgentEffortLevel;
  /** Current app view. Omit when no view is open. */
  current_view?: AgentView;
  /** Blocks the user attached to the prompt. Omit when none. */
  blocks?: AgentBlock[];
  /** Images the user attached to the prompt. Omit when none. */
  images?: AgentImageData[];
  /** Validation findings the user attached to the prompt. Omit when none. */
  issues?: AgentIssue[];
}

const promptRequestSchema = ts.exact<PromptRequest>()(
  ts.object(
    {
      provider: agentProviderIdSchema,
      session_id: ts.string(),
      message_id: ts.string(),
      new_session: ts.boolean(),
      text: ts.string(),
      model: ts.string(),
      thinking: ts.boolean(),
      effort: agentEffortLevelSchema,
      current_view: agentViewSchema,
      blocks: ts.array(agentBlockSchema),
      images: ts.array(agentImageDataSchema),
      issues: ts.array(agentIssueSchema),
    },
    { required: ['provider', 'session_id', 'message_id', 'new_session', 'text'] },
  ),
);

export interface PromptResponse {
  /** The ID of the accepted prompt. */
  message_id: string;
}

const promptResponseSchema = ts.exact<PromptResponse>()(ts.robject({ message_id: ts.string() }));

/**
 * Accepts a prompt by message ID. Duplicate requests do not start another
 * turn. A turn starts when a slot is free and earlier prompts in the session
 * have finished.
 */
export const PostPromptSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({ schema: promptRequestSchema }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: promptResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface SessionSummary {
  provider: AgentProviderId;
  id: string;
  /** Custom title, summary, or first prompt. */
  title: string;
  /** Last-modified time, milliseconds since epoch. */
  last_modified: number;
}

export interface SessionsResponse {
  sessions: SessionSummary[];
}

const sessionSummarySchema = ts.exact<SessionSummary>()(
  ts.robject({
    provider: agentProviderIdSchema,
    id: ts.string(),
    title: ts.string(),
    last_modified: ts.number(),
  }),
);

const sessionsResponseSchema = ts.exact<SessionsResponse>()(
  ts.robject({ sessions: ts.array(sessionSummarySchema) }),
);

/**
 * Lists the agent's stored sessions from its working directory. Sessions from
 * other Git worktrees of the repository are excluded.
 */
export const GetSessionsSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionsResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

/**
 * - `idle`: no turn is running.
 * - `queued`: a prompt waits for a turn slot; no turn is running.
 * - `running`: a turn is running.
 * - `interrupted`: the turn's process ended without a result.
 * - `external`: no turn is running or queued, and an interactive agent
 *   process outside Noemata, such as Claude Desktop or a terminal, holds the
 *   session. The panel does not prompt the session while it is held.
 */
export type AgentSessionStatus = 'idle' | 'queued' | 'running' | 'interrupted' | 'external';

const agentSessionStatusSchema = ts.exact<AgentSessionStatus>()(
  ts.string({ enum: ts.enum('idle', 'queued', 'running', 'interrupted', 'external') }),
);

/** A prompt whose turn has not ended. */
export interface PendingPrompt {
  message_id: string;
  /** Prompt text stored by the agent. */
  text: string;
}

const pendingPromptSchema = ts.exact<PendingPrompt>()(
  ts.robject({ message_id: ts.string(), text: ts.string() }),
);

/** Model and effort level stored with a prompt. */
export interface AgentSelection {
  /** Model ID. Absent when the agent default was selected. */
  model?: string;
  /** Absent when the selected model takes no effort level. */
  effort?: AgentEffortLevel;
}

const agentSelectionSchema = ts.exact<AgentSelection>()(
  ts.object({ model: ts.string(), effort: agentEffortLevelSchema }),
);

export interface SessionDetailResponse {
  provider: AgentProviderId;
  /** Custom title, summary, or first prompt. */
  title: string;
  status: AgentSessionStatus;
  /** Stored events through the running prompt, when a turn is running. */
  events: AgentEvent[];
  /** The prompt of the running turn, or `null` when no turn runs. */
  running: PendingPrompt | null;
  /** The prompts that wait for a turn, oldest first. */
  queued: PendingPrompt[];
  /**
   * Model and effort from the latest prompt. `null` when the session has no prompt.
   */
  selection: AgentSelection | null;
}

const sessionDetailResponseSchema: Schema<SessionDetailResponse> = ts.robject({
  provider: agentProviderIdSchema,
  title: ts.string(),
  status: agentSessionStatusSchema,
  events: ts.array(ts.any<AgentEvent>()),
  running: ts.oneOf([pendingPromptSchema, ts.null()]),
  queued: ts.array(pendingPromptSchema),
  selection: ts.oneOf([agentSelectionSchema, ts.null()]),
});

/** Returns a session's title, status, stored events, and pending prompts. */
export const GetSessionSpec = oats.operation({
  parameters: [{ in: 'path', name: 'sessionId', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionDetailResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

/** Names a draft file that an ended turn changed. */
export interface TurnFileVersionsRequest {
  /** Position of the turn in its session, starting at 1. */
  turn: number;
  /** Path relative to the project directory. */
  path: string;
}

/** The text of a draft file at the start and at the end of a turn. */
export interface TurnFileVersionsResponse {
  /** `null` when the draft had no file at the path when the turn started. */
  before: string | null;
  /** `null` when the draft had no file at the path after the turn ended. */
  after: string | null;
}

/** Returns a draft file's text at the start and end of an ended turn. */
export const PostTurnFileVersionsSpec = oats.operation({
  parameters: [{ in: 'path', name: 'sessionId', required: true }],
  requestBody: oats.requestBody({
    content: oats.json({
      schema: ts.exact<TurnFileVersionsRequest>()(
        ts.robject({ turn: ts.number(), path: ts.string() }),
      ),
    }),
  }),
  responses: oats.responses({
    '200': oats.response({
      content: oats.json({
        schema: ts.exact<TurnFileVersionsResponse>()(
          ts.robject({
            before: ts.oneOf([ts.string(), ts.null()]),
            after: ts.oneOf([ts.string(), ts.null()]),
          }),
        ),
      }),
    }),
    ...defaultErrorResponses,
  }),
});

/**
 * Streams the events of one prompt's turn from the turn's start until the turn
 * ends. For a queued prompt, the events start when its turn starts. The stream
 * is empty when the prompt was removed before its turn started.
 */
export const GetMessageEventsSpec = oats.operation({
  parameters: [
    { in: 'path', name: 'sessionId', required: true },
    { in: 'path', name: 'messageId', required: true },
  ],
  responses: oats.responses({
    '200': oats.response({ content: oats.eventStream({ schema: ts.any<AgentEvent>() }) }),
    ...defaultErrorResponses,
  }),
});

/**
 * Returns a stored prompt image or command screenshot. A matching
 * `If-None-Match` header receives a 304 response without a body.
 */
export const GetSessionImageSpec = oats.operation({
  parameters: [
    { in: 'path', name: 'sessionId', required: true },
    { in: 'path', name: 'imageId', required: true },
  ],
  responses: oats.responses({
    '200': oats.response({ content: oats.image() }),
    '304': oats.response({}),
    ...defaultErrorResponses,
  }),
});

export interface SessionStopResponse {
  /** Whether a running turn was stopped or a queued prompt was removed. */
  stopped: boolean;
}

const sessionStopResponseSchema = ts.exact<SessionStopResponse>()(
  ts.robject({ stopped: ts.boolean() }),
);

/** Stops the session's running turn and removes its queued prompts. */
export const PostSessionStopSpec = oats.operation({
  parameters: [{ in: 'path', name: 'sessionId', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionStopResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface SessionInterruptResponse {
  /** Whether a running turn was stopped. */
  interrupted: boolean;
}

const sessionInterruptResponseSchema = ts.exact<SessionInterruptResponse>()(
  ts.robject({ interrupted: ts.boolean() }),
);

/**
 * Stops the session's running turn and keeps its queued prompts. The queued
 * prompts start as one turn when the stopped turn's process ends.
 */
export const PostSessionInterruptSpec = oats.operation({
  parameters: [{ in: 'path', name: 'sessionId', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionInterruptResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface SessionTitleRequest {
  /** New title of the session. Not empty. */
  title: string;
}

const sessionTitleSchema = ts.exact<SessionTitleRequest>()(ts.robject({ title: ts.string() }));

/** Sets the title of a session the agent stores. Does nothing when the agent stores none. */
export const PostSessionTitleSpec = oats.operation({
  requestBody: oats.requestBody({ content: oats.json({ schema: sessionTitleSchema }) }),
  parameters: [{ in: 'path', name: 'sessionId', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionTitleSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface QueuedPromptDeleteResponse {
  /** Whether the prompt was waiting in the queue and is now removed. */
  removed: boolean;
}

const queuedPromptDeleteResponseSchema = ts.exact<QueuedPromptDeleteResponse>()(
  ts.robject({ removed: ts.boolean() }),
);

/**
 * Removes a queued prompt. Responds with `removed: false` when the prompt is
 * not in the queue, such as when its turn has started.
 */
export const DeleteQueuedPromptSpec = oats.operation({
  parameters: [
    { in: 'path', name: 'sessionId', required: true },
    { in: 'path', name: 'messageId', required: true },
  ],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: queuedPromptDeleteResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface SessionDeleteResponse {
  /** ID of the deleted session. */
  session_id: string;
}

const sessionDeleteResponseSchema = ts.exact<SessionDeleteResponse>()(
  ts.robject({ session_id: ts.string() }),
);

/**
 * Stops the running turn and deletes the queued prompts, turn files, and
 * transcript. Responds 409 when the turn process remains active.
 */
export const DeleteSessionSpec = oats.operation({
  parameters: [{ in: 'path', name: 'sessionId', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionDeleteResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface SessionStatusesResponse {
  /** Non-idle session statuses, keyed by session ID. */
  statuses: Record<string, AgentSessionStatus>;
}

const sessionStatusesResponseSchema = ts.exact<SessionStatusesResponse>()(
  ts.robject({
    statuses: ts.object({}, { additionalProperties: agentSessionStatusSchema }),
  }),
);

/** Returns non-idle session statuses. */
export const GetSessionStatusesSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: sessionStatusesResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export type ModelsResponse = AgentModels;

const modelsResponseSchema = ts.exact<ModelsResponse>()(
  ts.object(
    { models: ts.array(agentModelOptionSchema), default_model: agentDefaultModelSchema },
    { required: ['models'] },
  ),
);

/** Returns configured models or the models reported by the agent installation. */
export const GetModelsSpec = oats.operation({
  parameters: [{ in: 'query', name: 'provider', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: modelsResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export interface LoginStatusResponse {
  /** `null` when the agent's check finds no login problem, or when the agent has no check. */
  login_required: AgentLoginRequired | null;
}

const loginStatusResponseSchema: Schema<LoginStatusResponse> = ts.robject({
  login_required: ts.oneOf([ts.robject({ message: ts.string() }), ts.null()]),
});

/**
 * Checks whether the agent needs a new login and refreshes stored credentials
 * when the provider supports a check without a model request.
 */
export const GetLoginStatusSpec = oats.operation({
  parameters: [{ in: 'query', name: 'provider', required: true }],
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: loginStatusResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export const AgentSpecs = oats.paths({
  '/internal/agent/prompt': oats.path({ post: PostPromptSpec }),
  '/internal/agent/models': oats.path({ get: GetModelsSpec }),
  '/internal/agent/login_status': oats.path({ get: GetLoginStatusSpec }),
  '/internal/agent/sessions': oats.path({ get: GetSessionsSpec }),
  '/internal/agent/session_statuses': oats.path({ get: GetSessionStatusesSpec }),
  '/internal/agent/sessions/{sessionId}': oats.path({
    get: GetSessionSpec,
    delete: DeleteSessionSpec,
  }),
  '/internal/agent/sessions/{sessionId}/messages/{messageId}/events': oats.path({
    get: GetMessageEventsSpec,
  }),
  '/internal/agent/sessions/{sessionId}/queue/{messageId}': oats.path({
    delete: DeleteQueuedPromptSpec,
  }),
  '/internal/agent/sessions/{sessionId}/file_versions': oats.path({
    post: PostTurnFileVersionsSpec,
  }),
  '/internal/agent/sessions/{sessionId}/images/{imageId}': oats.path({
    get: GetSessionImageSpec,
  }),
  '/internal/agent/sessions/{sessionId}/stop': oats.path({ post: PostSessionStopSpec }),
  '/internal/agent/sessions/{sessionId}/interrupt': oats.path({ post: PostSessionInterruptSpec }),
  '/internal/agent/sessions/{sessionId}/title': oats.path({ post: PostSessionTitleSpec }),
});
