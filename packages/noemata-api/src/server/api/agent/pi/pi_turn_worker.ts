import { text } from 'node:stream/consumers';
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
} from '@earendil-works/pi-coding-agent';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentEffortLevel } from '@noemata/specs/model/agent/model_option.ts';
import { onAbort } from '@noemata/std/abort.ts';
import type { AgentTurnPrompt } from '../agent_turn_adapter.ts';
import { exists } from '../agent_session_files.ts';
import { PANEL_INSTRUCTIONS } from '../panel_instructions.ts';
import { readOverviewSkill } from '../read_overview_skill.ts';
import { PiError } from './pi_errors.ts';
import { piSessionEvents } from './pi_events.ts';
import { PI_NO_LOGIN, piLoginRequired } from './pi_login.ts';
import { piModels, piThinkingLevel, selectPiModel } from './pi_models.ts';
import { piSessionFile } from './pi_session.ts';

/** Runs Pi's SDK in the durable queue's worker, with a native transcript per conversation. */
export async function runPiTurn(stopping: AbortSignal): Promise<void> {
  const [sessionDir, optionsJSON] = process.argv.slice(3);
  const options: {
    model?: string;
    effort?: AgentEffortLevel;
    thinking?: boolean;
    resume: boolean;
  } = JSON.parse(optionsJSON);
  const input: { session_id: string; prompts: AgentTurnPrompt[] } = JSON.parse(
    await text(process.stdin),
  );
  const emit = (event: AgentEvent) => {
    process.stdout.write(JSON.stringify(event) + '\n');
  };
  try {
    stopping.throwIfAborted();
    const file = piSessionFile(sessionDir);
    if (options.resume && !(await exists(file))) {
      throw new PiError('The native Pi session is missing; start a new conversation.');
    }
    const [{ runtime, models, settings, defaultModel }, overview] = await Promise.all([
      piModels(process.cwd(), stopping),
      readOverviewSkill(process.cwd()),
    ]);
    stopping.throwIfAborted();
    const manager = SessionManager.open(file, sessionDir, process.cwd());
    const model = options.model ? selectPiModel(models, options.model) : defaultModel;
    const loader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      settingsManager: settings,
      appendSystemPrompt: [
        PANEL_INSTRUCTIONS,
        overview ?? '',
        'Interactive dialogs are unavailable. Explain missing information in your reply.',
      ],
    });
    const [login] = await Promise.all([piLoginRequired(runtime, model, stopping), loader.reload()]);
    if (login !== null || !model) {
      emit({ login_required: login ?? PI_NO_LOGIN });
      emit({ result: { session_id: input.session_id, is_error: true, num_turns: 0 } });
      return;
    }
    stopping.throwIfAborted();
    const { session } = await createAgentSession({
      cwd: process.cwd(),
      modelRuntime: runtime,
      model,
      sessionManager: manager,
      settingsManager: settings,
      resourceLoader: loader,
    });
    const off = onAbort(stopping, () => {
      void session.abort().catch(() => {});
    });
    let completedTurns = 0;
    let assistantMessages = 0;
    const unsubscribe = session.subscribe((event) => {
      if (event.type === 'turn_end') {
        completedTurns++;
      }
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        assistantMessages++;
      }
      piSessionEvents(event).forEach(emit);
    });
    try {
      const level =
        options.thinking === false
          ? 'off'
          : options.effort
            ? piThinkingLevel(options.effort)
            : undefined;
      if (level !== undefined) {
        if (options.thinking !== false && !session.getAvailableThinkingLevels().includes(level)) {
          throw new PiError(
            `Pi model ${model.provider}/${model.id} does not support effort ${options.effort}`,
          );
        }
        session.setThinkingLevel(level);
      }
      await session.bindExtensions({ mode: 'rpc' });
      stopping.throwIfAborted();
      emit({ system: { session_id: input.session_id } });
      await session.prompt(input.prompts.map((prompt) => prompt.text).join('\n\n'), {
        source: 'rpc',
        expandPromptTemplates: false,
        images: input.prompts
          .flatMap((prompt) => prompt.images)
          .map((image) => ({
            type: 'image',
            data: image.data,
            mimeType: image.media_type,
          })),
      });
      if (!stopping.aborted) {
        const context = session.getContextUsage();
        if (context) {
          emit({ context_window: { tokens: context.contextWindow } });
          if (context.tokens !== null) {
            emit({ usage: { context_tokens: context.tokens } });
          }
        }
        const last = session.messages.findLast((message) => message.role === 'assistant');
        const failed =
          assistantMessages === 0 ||
          !last ||
          last.stopReason === 'error' ||
          last.stopReason === 'aborted';
        if (failed) {
          emit({
            error: {
              message: last?.errorMessage ?? 'Pi ended without a successful assistant response',
            },
          });
        }
        emit({
          result: { session_id: input.session_id, is_error: failed, num_turns: completedTurns },
        });
      }
    } finally {
      off();
      unsubscribe();
      try {
        await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
      } finally {
        session.dispose();
      }
    }
  } catch (error) {
    if (!stopping.aborted) {
      emit({ error: { message: error instanceof Error ? error.message : String(error) } });
      process.exitCode = 1;
    }
  }
}
