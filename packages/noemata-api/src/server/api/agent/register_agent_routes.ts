import { createReadStream } from 'node:fs';
import {
  AGENT_PROVIDERS,
  type AgentProviderId,
} from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import {
  DeleteQueuedPromptSpec,
  DeleteSessionSpec,
  GetMessageEventsSpec,
  GetLoginStatusSpec,
  GetModelsSpec,
  GetSessionImageSpec,
  GetSessionSpec,
  GetSessionStatusesSpec,
  GetSessionsSpec,
  PostPromptSpec,
  PostSessionInterruptSpec,
  PostSessionStopSpec,
  PostSessionTitleSpec,
  PostTurnFileVersionsSpec,
} from '@noemata/specs/api/agent/agent_specs.ts';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  NotImplementedError,
} from '@noemata/tinyschema/oats';
import type { AuthenticatedAPI, AuthenticatedAPIContext } from '../auth/auth_context.ts';
import { revalidationHeaders } from '../../fastify/response.ts';
import type { APIContext } from '../context/api_context.ts';
import { agentTurnAdapters } from './agent_turn_adapters.ts';
import { validateAgentEffort } from './agent_effort.ts';
import type { AgentDriver } from './agent_driver.ts';
import { AgentReadProcess } from './agent_read_process.ts';
import { createAgentEventStream } from './agent_event_stream.ts';
import { turnUserPrompts, type AgentMessage, type AgentTurnMessage } from './agent_messages.ts';
import { AgentTurnStillRunningError } from './agent_session_errors.ts';
import { isAgentUUID } from './agent_session_files.ts';
import { resolveEnabledAgent, type EnabledAgent } from './resolve_enabled_agent.ts';

/** Validates a session or message ID from a request. */
function validUUID(id: string): string {
  if (!isAgentUUID(id)) {
    throw new BadRequestError(`\`${id}\` is not a UUID.`);
  }
  return id;
}

/** Returns stored events through the running turn's user event, adding it when absent. */
function eventsBeforeRunningTurn(events: AgentEvent[], running: AgentTurnMessage): AgentEvent[] {
  const id = running.prompts[0].message_id;
  const promptIndex = events.findIndex(
    (event) => 'user' in event && event.user.prompts[0]?.message_id === id,
  );
  return promptIndex === -1
    ? [...events, { user: { prompts: turnUserPrompts(running) } }]
    : events.slice(0, promptIndex + 1);
}

/** Registers the agent panel API routes. */
export function registerAgentRoutes(
  api: AuthenticatedAPI,
  deps: {
    closing: AbortSignal;
    /** Entry script for the agent read process. */
    agentReadsFilename: URL;
  },
) {
  // Returns the configured agent or throws 501 when no disk-backed agent is available.
  const enabledAgent = (
    context: APIContext & AuthenticatedAPIContext,
    provider?: AgentProviderId,
  ): EnabledAgent => {
    const agent = resolveEnabledAgent(context.config, context.projectDir, provider);
    if (!agent) {
      throw new NotImplementedError(
        'The agent panel is not enabled: this deployment has no configured agent provider, no disk-backed workspace to run in, or a server that listens on a non-loopback address.',
      );
    }
    return agent;
  };

  const createDriver = (
    context: APIContext & AuthenticatedAPIContext,
    provider: AgentProviderId,
  ): AgentDriver => new AgentReadProcess(deps.agentReadsFilename, enabledAgent(context, provider));

  // Returns the enabled agents, in catalog order.
  const enabledAgents = (context: APIContext & AuthenticatedAPIContext): EnabledAgent[] =>
    AGENT_PROVIDERS.flatMap(
      ({ id }) => resolveEnabledAgent(context.config, context.projectDir, id) ?? [],
    );

  api.post('/internal/agent/prompt', { spec: PostPromptSpec }, async (request, response) => {
    const body = request.params.body;
    const messageId = validUUID(body.message_id);
    await request.context.agentSessions.submit(enabledAgent(request.context, body.provider), {
      sessionId: validUUID(body.session_id),
      messageId,
      newSession: body.new_session,
      text: body.text,
      model: body.model,
      thinking: body.thinking,
      effort: body.effort,
      currentView: body.current_view,
      blocks: body.blocks,
      images: body.images,
      issues: body.issues,
    });
    return response.reply(200).json({ message_id: messageId });
  });

  // Sets a pending title in the agent once the agent stores the session.
  const applyPendingTitle = async (
    context: APIContext & AuthenticatedAPIContext,
    driver: AgentDriver,
    sessionId: string,
    title: string,
  ): Promise<void> => {
    if (await driver.renameSession(sessionId, title, context.signal)) {
      await context.agentSessions.dropPendingTitle(sessionId);
    }
  };

  const queryProvider = (value: string): AgentProviderId => {
    const provider = AGENT_PROVIDERS.find(({ id }) => id === value)?.id;
    if (!provider) {
      throw new BadRequestError('Unknown agent provider');
    }
    return provider;
  };

  api.get('/internal/agent/models', { spec: GetModelsSpec }, async (request, response) => {
    const provider = queryProvider(request.params.query.provider);
    const agent = enabledAgent(request.context, provider);
    const configured = agent.config.models;
    if (configured) {
      const models = configured.map((model) => {
        for (const effort of model.effort_levels ?? []) {
          validateAgentEffort(agent, model.name, effort);
        }
        return {
          ...model,
          ...(model.effort_levels && {
            effort_levels: agentTurnAdapters[provider].effortLevels.filter((effort) =>
              model.effort_levels?.includes(effort),
            ),
          }),
        };
      });
      return response.reply(200).json({ models });
    }
    const driver = createDriver(request.context, provider);
    return response.reply(200).json(await driver.listModels(request.context.signal));
  });

  api.get(
    '/internal/agent/login_status',
    { spec: GetLoginStatusSpec },
    async (request, response) => {
      const driver = createDriver(request.context, queryProvider(request.params.query.provider));
      return response
        .reply(200)
        .json({ login_required: await driver.checkLogin(request.context.signal) });
    },
  );

  api.get('/internal/agent/sessions', { spec: GetSessionsSpec }, async (request, response) => {
    enabledAgent(request.context);
    const drivers = enabledAgents(request.context).map((agent) => ({
      provider: agent.provider,
      driver: new AgentReadProcess(deps.agentReadsFilename, agent),
    }));
    const [storedGroups, queued, pendingTitles] = await Promise.all([
      Promise.all(drivers.map(({ driver }) => driver.listSessions(request.context.signal))),
      request.context.agentSessions.queuedSessions(),
      request.context.agentSessions.pendingTitles(),
    ]);
    const stored = storedGroups.flat();
    await Promise.all(
      stored.flatMap((session) => {
        const title = pendingTitles.get(session.id);
        return title
          ? [
              applyPendingTitle(
                request.context,
                createDriver(request.context, session.provider),
                session.id,
                title,
              ),
            ]
          : [];
      }),
    );
    // Use the provider title when the session has one.
    const storedIds = new Set(stored.map((session) => session.id));
    const sessions = [...queued.filter((session) => !storedIds.has(session.id)), ...stored].map(
      (session) => ({ ...session, title: pendingTitles.get(session.id) ?? session.title }),
    );
    return response
      .reply(200)
      .json({ sessions: sessions.sort((a, b) => b.last_modified - a.last_modified) });
  });

  api.get(
    '/internal/agent/session_statuses',
    { spec: GetSessionStatusesSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const statuses = await request.context.agentSessions.statuses();
      return response.reply(200).json({ statuses });
    },
  );

  api.get(
    '/internal/agent/sessions/{sessionId}',
    { spec: GetSessionSpec },
    async (request, response) => {
      const sessionId = validUUID(request.params.path.sessionId);
      const provider = await request.context.agentSessions.provider(sessionId);
      const driver = createDriver(request.context, provider);
      const [history, session, selection, pendingTitle] = await Promise.all([
        driver.getSessionHistory(sessionId, request.context.signal),
        request.context.agentSessions.session(sessionId),
        request.context.agentSessions.selection(sessionId),
        request.context.agentSessions.pendingTitle(sessionId),
      ]);
      if (pendingTitle) {
        await applyPendingTitle(request.context, driver, sessionId, pendingTitle);
      }
      const pending = ({ message_id, text }: AgentMessage) => ({ message_id, text });
      return response.reply(200).json({
        provider,
        title: pendingTitle || history.title,
        status: session.status,
        // The running turn's commands and file changes arrive in that turn's event stream.
        events: await request.context.agentSessions.withActivity(
          sessionId,
          session.running === null
            ? history.events
            : eventsBeforeRunningTurn(history.events, session.running),
        ),
        running: session.running === null ? null : pending(session.running.prompts[0]),
        queued: session.queued.map(pending),
        selection,
      });
    },
  );

  api.post(
    '/internal/agent/sessions/{sessionId}/title',
    { spec: PostSessionTitleSpec },
    async (request, response) => {
      const sessionId = validUUID(request.params.path.sessionId);
      const title = request.params.body.title.trim();
      if (!title) {
        throw new BadRequestError('The title is empty.');
      }
      const provider = await request.context.agentSessions.provider(sessionId);
      const driver = createDriver(request.context, provider);
      // Keep the title until the agent stores the session.
      if (!(await driver.renameSession(sessionId, title, request.context.signal))) {
        await request.context.agentSessions.keepTitle(sessionId, title);
      }
      return response.reply(200).json({ title });
    },
  );

  api.delete(
    '/internal/agent/sessions/{sessionId}',
    { spec: DeleteSessionSpec },
    async (request, response) => {
      const sessionId = validUUID(request.params.path.sessionId);
      const provider = await request.context.agentSessions.provider(sessionId);
      const driver = createDriver(request.context, provider);
      // Use the server shutdown signal while polling and deleting the transcript.
      try {
        await request.context.agentSessions.delete(sessionId, deps.closing, () =>
          driver.deleteSession(sessionId, deps.closing),
        );
      } catch (error) {
        if (AgentTurnStillRunningError.is(error)) {
          throw new ConflictError(error.message, { cause: error });
        }
        throw error;
      }
      return response.reply(200).json({ session_id: sessionId });
    },
  );

  api.get(
    '/internal/agent/sessions/{sessionId}/messages/{messageId}/events',
    { spec: GetMessageEventsSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const sessionId = validUUID(request.params.path.sessionId);
      const messageId = validUUID(request.params.path.messageId);
      const signal = AbortSignal.any([request.context.signal, deps.closing]);
      const stream = createAgentEventStream({
        signal,
        run: (write) => request.context.agentSessions.follow(sessionId, messageId, signal, write),
        logger: request.context.logger,
      });
      return response.reply(200).eventStream(stream);
    },
  );

  api.delete(
    '/internal/agent/sessions/{sessionId}/queue/{messageId}',
    { spec: DeleteQueuedPromptSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const removed = await request.context.agentSessions.removeQueued(
        validUUID(request.params.path.sessionId),
        validUUID(request.params.path.messageId),
      );
      return response.reply(200).json({ removed });
    },
  );

  api.post(
    '/internal/agent/sessions/{sessionId}/file_versions',
    { spec: PostTurnFileVersionsSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const sessionId = validUUID(request.params.path.sessionId);
      const { turn, path } = request.params.body;
      if (!Number.isInteger(turn) || turn < 1) {
        throw new BadRequestError(`\`${turn}\` is not a turn index.`);
      }
      const versions = await request.context.agentSessions.fileVersions(
        sessionId,
        turn,
        path,
        request.context.signal,
      );
      if (versions === null) {
        throw new NotFoundError(`Turn ${turn} of the session has no recorded file changes.`);
      }
      return response.reply(200).json(versions);
    },
  );

  api.get(
    '/internal/agent/sessions/{sessionId}/images/{imageId}',
    { spec: GetSessionImageSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const imageId = validUUID(request.params.path.imageId);
      const image = await request.context.agentSessions.image(
        validUUID(request.params.path.sessionId),
        imageId,
      );
      if (image === null) {
        throw new NotFoundError('The session has no image with this ID.');
      }
      // Use the stored image ID as its ETag.
      const etag = `"${imageId}"`;
      if (request.headers['if-none-match'] === etag) {
        return response.reply(304).send(revalidationHeaders(etag));
      }
      return response
        .reply(200)
        .image(createReadStream(image.path), { contentType: image.media_type, etag });
    },
  );

  api.post(
    '/internal/agent/sessions/{sessionId}/interrupt',
    { spec: PostSessionInterruptSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const sessionId = validUUID(request.params.path.sessionId);
      const interrupted = await request.context.agentSessions.interrupt(sessionId);
      return response.reply(200).json({ interrupted });
    },
  );

  api.post(
    '/internal/agent/sessions/{sessionId}/stop',
    { spec: PostSessionStopSpec },
    async (request, response) => {
      enabledAgent(request.context);
      const sessionId = validUUID(request.params.path.sessionId);
      const stopped = await request.context.agentSessions.stop(sessionId);
      return response.reply(200).json({ stopped });
    },
  );
}
