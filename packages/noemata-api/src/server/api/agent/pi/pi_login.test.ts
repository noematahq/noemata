import { ModelsError } from '@earendil-works/pi-ai/models';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { piLoginRequired } from './pi_login.ts';

type PiModel = ReturnType<ModelRuntime['getModels']>[number];

const model = { provider: 'anthropic', id: 'claude' } as PiModel;
const signal = new AbortController().signal;
const runtime = (getAuth: () => Promise<undefined | object>) =>
  ({ getAuth }) as Pick<ModelRuntime, 'getAuth'>;

describe('piLoginRequired', () => {
  it('finds no login problem when the credential resolves', async () => {
    expect(
      await piLoginRequired(
        runtime(async () => ({ auth: {} })),
        model,
        signal,
      ),
    ).toBeNull();
  });

  it('reports a provider without credentials', async () => {
    expect(
      await piLoginRequired(
        runtime(async () => undefined),
        model,
        signal,
      ),
    ).toEqual({
      message: 'Pi has no credentials for anthropic.',
    });
  });

  it('reports an OAuth login that could not be refreshed', async () => {
    const failed = runtime(async () => {
      throw new ModelsError('oauth', 'OAuth refresh failed for anthropic');
    });
    expect(await piLoginRequired(failed, model, signal)).toEqual({
      message: "Pi's anthropic login has expired and could not be refreshed.",
    });
  });

  it('rethrows other credential errors', async () => {
    const failed = runtime(async () => {
      throw new ModelsError('auth', 'Credential store read failed for anthropic');
    });
    await expect(piLoginRequired(failed, model, signal)).rejects.toThrow(
      'Credential store read failed',
    );
  });
});
