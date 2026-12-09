import { ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent';
import { getSupportedThinkingLevels, type ModelThinkingLevel } from '@earendil-works/pi-ai';
import type {
  AgentEffortLevel,
  AgentModelOption,
} from '@noemata/specs/model/agent/model_option.ts';
import { PiError } from './pi_errors.ts';

import { PI_EFFORT_LEVELS } from './pi_effort.ts';
type PiModel = ReturnType<ModelRuntime['getModels']>[number];

/** Maps Pi's off level to the panel's serialized none value. */
export function piThinkingLevel(effort: AgentEffortLevel): ModelThinkingLevel {
  if (effort === 'ultra') {
    throw new PiError('Pi does not support ultra effort');
  }
  return effort === 'none' ? 'off' : effort;
}

/** Uses provider-qualified model IDs so identically named models remain distinct. */
export function piModelOption(model: PiModel): AgentModelOption {
  const levels = getSupportedThinkingLevels(model);
  return {
    name: `${model.provider}/${model.id}`,
    label: `${model.name} (${model.provider})`,
    ...(model.reasoning && {
      effort_levels: PI_EFFORT_LEVELS.filter((effort) => levels.includes(piThinkingLevel(effort))),
    }),
  };
}

/** Resolves authenticated models and the configured Pi default without loading extensions. */
export async function piModels(cwd: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const runtime = await ModelRuntime.create({ signal });
  const models = await runtime.getAvailable(undefined, { signal });
  signal.throwIfAborted();
  const settings = SettingsManager.create(cwd);
  const defaultModel =
    models.find(
      (model) =>
        model.provider === settings.getDefaultProvider() && model.id === settings.getDefaultModel(),
    ) ?? models[0];
  return { runtime, models, settings, defaultModel };
}

export function selectPiModel(models: readonly PiModel[], name: string): PiModel {
  const model = models.find((candidate) => `${candidate.provider}/${candidate.id}` === name);
  if (!model) {
    throw new PiError(
      `Pi model ${name} is unavailable. Configure its credentials and use a provider/model ID.`,
    );
  }
  return model;
}
