import { NEVER, type Observable } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { ensureError } from '@noemata/std/error.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { getCurrentHooks } from '../../../runtime/hooks/hooks_context.ts';
import {
  useCompiler,
  type ExpressionCompilationContext,
} from '../../../runtime/hooks/use_compiler.ts';
import { useActivationScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';

/** One action activation. */
export interface ActionActivation {
  /** Names the activation. A new key discards the running evaluation and starts again. */
  key: string;
  /**
   * The context the action compiles in, with the activation's fields bound.
   * Keep its identity for the activation: a new context starts the action again.
   */
  context: ExpressionCompilationContext;
}

/** Output and status of the current action activation. */
export interface ActionRun {
  /** The action's output, or `null` without an activation. */
  output$: Observable<unknown> | null;
  /** Whether the activation's evaluation has neither settled nor failed. */
  running: boolean;
  /**
   * Whether the output resolved and the work the activation started has no
   * pending tasks. A command succeeds at its outcome, a query at its first result.
   */
  succeeded: boolean;
  /** The compile or evaluation failure, or `null`. */
  error: Error | null;
}

const IDLE: ActionRun = { output$: null, running: false, succeeded: false, error: null };

/** Distinguishes no failure from an action that throws `undefined`. */
const NO_FAILURE = Symbol('no failure');

/**
 * Evaluates `action` in a child zone owned by `activation`. The run succeeds
 * when its output resolves and the work it started settles. A new activation
 * key disposes the previous evaluation.
 */
export function useActionRun(
  action: Expression | null,
  activation: ActionActivation | null,
): ActionRun {
  const key = action === null || activation === null ? null : activation.key;
  const scopes = useActivationScopes(key === null ? [] : [key]);
  if (action === null || activation === null || key === null) {
    return IDLE;
  }
  return scopes.run(key, () => {
    const compile = useCompiler();
    let output$: Observable<unknown> = NEVER;
    let failure: unknown = NO_FAILURE;
    try {
      output$ = compile('action', action, activation.context);
    } catch (error) {
      if (BlockSuspendSignal.is(error)) {
        throw error;
      }
      failure = error;
    }
    const result = useObservable(output$);
    const error = result.state === 'rejected' ? result.error : failure;
    if (error !== NO_FAILURE) {
      return { output$, running: false, succeeded: false, error: ensureError(error) };
    }
    const succeeded = result.state === 'resolved' && getCurrentHooks().zone.isSettled();
    return { output$, running: !succeeded, succeeded, error: null };
  });
}
