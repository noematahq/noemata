import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { FrameStoreOptions } from '@noemata/frames/shared/store/frame_store.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';

/** Lists known workflow users in the checkout; published and in-flight executions may differ. */
export async function secretDependents(
  projectDir: string,
  path: string,
  dialect: FrameStoreOptions['dialect'],
  credentials: CredentialClient,
  signal: AbortSignal,
): Promise<{ workflows: string[]; incomplete: boolean }> {
  const store = await openCheckoutFrameStore(
    { dir: projectDir, signal },
    { dialect, credentials, planner: null },
  );
  try {
    const result = await store.listWorkflows();
    signal.throwIfAborted();
    return {
      workflows: result.entries
        .filter(({ resolved }) => path in (resolved.definition.secret_sources ?? {}))
        .map(({ ref }) => ref)
        .sort(),
      incomplete: result.errors.size > 0,
    };
  } finally {
    store.dispose();
  }
}
