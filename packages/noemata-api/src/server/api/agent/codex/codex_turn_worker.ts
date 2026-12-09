import { text } from 'node:stream/consumers';
import type {
  CodexAgentConfig,
  CodexWorkspaceWriteConfig,
} from '@noemata/app-config/config/app/agents_config.ts';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { onAbort } from '@noemata/std/abort.ts';
import type { AgentTurnPrompt } from '../agent_turn_adapter.ts';
import { readOverviewSkill } from '../read_overview_skill.ts';
import { PANEL_INSTRUCTIONS } from '../panel_instructions.ts';
import { CODEX_EFFORT_LEVELS } from './codex_effort.ts';
import { listCodexModels } from './codex_models.ts';
import { codexItemEvents, codexUsageEvents } from './codex_events.ts';
import { CodexRPC } from './codex_rpc.ts';
import { CodexError } from './codex_errors.ts';
import { readCodexThread, saveCodexThread } from './codex_session.ts';

interface TurnResult {
  id: string;
  status: string;
  /** `codexErrorInfo` is `'unauthorized'` when the login expired or was revoked. */
  error: { message: string; codexErrorInfo?: unknown } | null;
}

/** Runs one turn in a detached worker owned by the durable queue. */
export async function runCodexTurn(stopping: AbortSignal): Promise<void> {
  const [sessionDir, executable, optionsJSON] = process.argv.slice(3);
  const options: {
    model?: string;
    effort?: string;
    thinking?: boolean;
    approval_policy?: CodexAgentConfig['approval_policy'];
    approvals_reviewer?: CodexAgentConfig['approvals_reviewer'];
    permission_profile?: string;
    sandbox_mode?: Extract<CodexAgentConfig, { sandbox_mode?: string }>['sandbox_mode'];
    sandbox_workspace_write?: CodexWorkspaceWriteConfig;
  } = JSON.parse(optionsJSON);
  const input: { session_id: string; message_id: string; prompts: AgentTurnPrompt[] } = JSON.parse(
    await text(process.stdin),
  );
  const emit = (event: AgentEvent) => {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  };
  const lifetime = new AbortController();
  const rpc = new CodexRPC(executable, process.cwd(), process.env, lifetime.signal);
  const finished = Promise.withResolvers<TurnResult>();
  void finished.promise.catch(() => {});
  let threadId: string | null = null;
  let turnId: string | null = null;
  let stopDeadline: ReturnType<typeof setTimeout> | undefined;
  const interrupt = () => {
    if (threadId && turnId) {
      void rpc
        .request('turn/interrupt', { threadId, turnId }, lifetime.signal)
        .catch(() => lifetime.abort());
    }
  };
  const stop = onAbort(stopping, () => {
    interrupt();
    stopDeadline = setTimeout(() => lifetime.abort(), 5000);
  });
  const aborted = onAbort(lifetime.signal, () =>
    finished.reject(new CodexError('Codex turn interrupted')),
  );
  const unsubscribe = rpc.subscribe(({ method, params }) => {
    if (method === 'connection/failed') {
      finished.reject(new CodexError(String(params.message)));
    }
    if (method === 'turn/started') {
      const turn = params.turn as TurnResult;
      turnId = turn.id;
      if (stopping.aborted) {
        interrupt();
      }
    }
    if (method === 'item/started' || method === 'item/completed') {
      codexItemEvents(params.item, method === 'item/started' ? 'started' : 'completed').forEach(
        emit,
      );
    }
    if (method === 'thread/tokenUsage/updated') {
      codexUsageEvents(params).forEach(emit);
    }
    if (method === 'turn/completed') {
      finished.resolve(params.turn as TurnResult);
    }
  });
  try {
    stopping.throwIfAborted();
    await rpc.initialize(lifetime.signal);
    const [native, overview, catalog] = await Promise.all([
      readCodexThread(sessionDir),
      readOverviewSkill(process.cwd()),
      options.model === undefined || options.thinking === false
        ? listCodexModels(rpc, lifetime.signal)
        : Promise.resolve([]),
    ]);
    const model = options.model ?? catalog.find((entry) => entry.isDefault)?.model;
    if (model === undefined) {
      throw new CodexError('Codex did not report a default model. Select a model explicitly.');
    }
    const sandbox =
      options.permission_profile === undefined
        ? (options.sandbox_mode ?? 'workspace-write')
        : undefined;
    const settings = {
      cwd: process.cwd(),
      model,
      approvalPolicy: options.approval_policy ?? 'never',
      approvalsReviewer: options.approvals_reviewer ?? 'user',
      ...(options.permission_profile === undefined
        ? { sandbox }
        : { permissions: options.permission_profile }),
      developerInstructions: `${PANEL_INSTRUCTIONS}\n\n${overview ?? ''}\nInteractive questions and user approval dialogs are unavailable. Native automatic approval review may be configured. Explain missing information or denied permissions in your reply.`,
      config: {
        ...(sandbox === 'workspace-write' && {
          sandbox_workspace_write: {
            network_access: options.sandbox_workspace_write?.network_access ?? true,
            writable_roots: options.sandbox_workspace_write?.writable_roots ?? [],
          },
        }),
        shell_environment_policy: {
          set: {
            NOEMATA_AGENT_SESSION_ID: input.session_id,
            NOEMATA_PROJECT_DIR: process.env.NOEMATA_PROJECT_DIR,
          },
        },
      },
    };
    const started = await rpc.request<{ thread: { id: string } }>(
      native === null ? 'thread/start' : 'thread/resume',
      native === null ? settings : { ...settings, threadId: native },
      lifetime.signal,
    );
    threadId = started.thread.id;
    await saveCodexThread(sessionDir, threadId);
    emit({ system: { session_id: input.session_id } });
    stopping.throwIfAborted();
    let effort = options.effort;
    if (options.thinking === false) {
      const selectedModel = catalog.find((entry) => entry.model === model);
      effort = CODEX_EFFORT_LEVELS.find((level) =>
        selectedModel?.supportedReasoningEfforts.some((entry) => entry.reasoningEffort === level),
      );
    }
    stopping.throwIfAborted();
    await rpc.request(
      'turn/start',
      {
        threadId,
        clientUserMessageId: input.message_id,
        input: input.prompts.flatMap(({ text: promptText, images }) => [
          ...images.map((image) => ({
            type: 'image',
            url: `data:${image.media_type};base64,${image.data}`,
          })),
          { type: 'text', text: promptText, text_elements: [] },
        ]),
        model,
        effort,
      },
      lifetime.signal,
    );
    const result = await finished.promise;
    if (result.error?.codexErrorInfo === 'unauthorized') {
      emit({ login_required: { message: result.error.message } });
    } else if (result.error) {
      emit({ error: { message: result.error.message } });
    }
    if (result.status !== 'interrupted') {
      emit({
        result: {
          session_id: input.session_id,
          is_error: result.status !== 'completed',
          num_turns: 1,
        },
      });
    }
  } catch (error) {
    if (!stopping.aborted) {
      emit({ error: { message: error instanceof Error ? error.message : String(error) } });
    }
    process.exitCode = 1;
  } finally {
    stop();
    aborted();
    unsubscribe();
    clearTimeout(stopDeadline);
    lifetime.abort();
    await rpc.close();
  }
}
