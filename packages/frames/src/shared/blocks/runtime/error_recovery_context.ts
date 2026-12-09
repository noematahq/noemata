import { createContextKey } from './context/context_key.ts';

/**
 * The engine's error-recovery handle, seeded at the root context (identity-based,
 * engine-level — never injected via an extend map).
 *
 * An errored block cannot heal itself: the error tore down its own streams (an
 * rxjs error is terminal), so it has nothing left to re-read. Recovery is driven
 * from the other side — whoever publishes an input a block could have failed on
 * calls {@link resetErroredNodes} when that input changes.
 */
export interface ErrorRecoverySource {
  /**
   * Remount every node currently holding an error — all of them, not only those
   * that read the caller's input. Healthy nodes are untouched, and a call made
   * from inside a render pass is ignored, so a remounted subtree re-publishing
   * what it reads cannot drive the next retry.
   */
  resetErroredNodes(): void;
}

export const ErrorRecoveryContext = createContextKey<ErrorRecoverySource>('ErrorRecovery');
