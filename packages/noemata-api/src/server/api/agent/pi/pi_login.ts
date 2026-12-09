import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { ModelsError } from '@earendil-works/pi-ai/models';
import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';

type PiModel = ReturnType<ModelRuntime['getModels']>[number];

/** Reported when Pi has no authenticated model. */
export const PI_NO_LOGIN: AgentLoginRequired = {
  message: 'Pi has no authenticated models. Sign in to a provider or set its API key.',
};

/**
 * Resolves the credential for `model` and refreshes expired OAuth credentials.
 * Returns a login message when no model is authenticated, or when credentials
 * are missing or cannot be refreshed.
 */
export async function piLoginRequired(
  runtime: Pick<ModelRuntime, 'getAuth'>,
  model: PiModel | undefined,
  signal: AbortSignal,
): Promise<AgentLoginRequired | null> {
  if (!model) {
    return PI_NO_LOGIN;
  }
  try {
    if ((await runtime.getAuth(model, { signal })) === undefined) {
      return { message: `Pi has no credentials for ${model.provider}.` };
    }
    return null;
  } catch (error) {
    if (error instanceof ModelsError && error.code === 'oauth') {
      return {
        message: `Pi's ${model.provider} login has expired and could not be refreshed.`,
      };
    }
    throw error;
  }
}
