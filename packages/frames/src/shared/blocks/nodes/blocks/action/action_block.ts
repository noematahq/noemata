import { NEVER, type Observable } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { describeError } from '@noemata/std/error.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { getCurrentHooks } from '../../../runtime/hooks/hooks_context.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import type { BLOCK_ACTION } from '../../../runtime/node.ts';
import { useNotify } from '../../../runtime/notifications.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { literalExtend } from '../context/literal_extend.ts';
import { usePublishContext } from '../context/use_extended_values.ts';

export interface BlockActionProps {
  /** The action expression, evaluated with `fields` in scope. */
  value: Expression;
  /** The activation's values, bound as literals in the expression's context. */
  fields: Record<string, unknown>;
  /**
   * Counts the activator's activations. A new number while the node is mounted
   * discards the running evaluation and starts one with the new `fields`.
   */
  activation: number;
}

/**
 * Internal block that evaluates an action expression in the activation's
 * context and ends the activation when the expression settles.
 *
 * TODO: replace this node with a hooks primitive that gives an activation its
 * own child `BlockRuntimeZone`, context, and error sink. A node is used because
 * child hook scopes share the parent's zone and error boundary, so a hook
 * cannot tell when the activation alone has settled or keep its failures from
 * erroring the activator. With that primitive, the activator compiles the
 * action in that scope and the engine special case for error attribution goes.
 */
export type BlockAction = { [BLOCK_ACTION]: [Expression, BlockActionProps] };

/** Marks "no failure" so a thrown `undefined` is not mistaken for success. */
const NO_FAILURE = Symbol('no failure');

/**
 * Evaluates `value` once and ends the activation when the value resolves and
 * this node's zone has no pending tasks. Commands therefore end at their
 * outcome, and queries end at their first result. Compilation and evaluation
 * failures are sent to the host notifier, end the activation, and are thrown
 * for the engine error channel to attribute to the activator.
 */
const actionReducer: Reducer<[Expression, BlockActionProps]> = {
  reduce([openExpr, props]) {
    const [, setOpen] = useBindableState<boolean>(openExpr, false);
    const extend = useMemo(() => literalExtend(props.fields), [props.fields]);
    const context = usePublishContext(extend);
    // The expression compiles in a scope per activation, so an activation that
    // replaces a running one disposes its evaluation and starts again with the
    // fields the context now holds. The context itself stays with the node.
    // `useCompiler` compiles in the scope that calls it, so it is called here.
    const key = String(props.activation);
    const { value$, failure: compileFailure } = useKeyedScopes([key]).run(key, () => {
      const compile = useCompiler();
      let value$: Observable<unknown> = NEVER;
      let failure: unknown = NO_FAILURE;
      try {
        value$ = compile(props.value, context);
      } catch (error) {
        if (BlockSuspendSignal.is(error)) {
          throw error;
        }
        failure = error;
      }
      return { value$, failure };
    });
    const result = useObservable(value$);
    const failure = result.state === 'rejected' ? result.error : compileFailure;
    const notify = useNotify();
    const settled = result.state === 'resolved' && getCurrentHooks().zone.isSettled();
    // One report per activation: a failed compile throws again on every cycle.
    const ended = useRef<number | null>(null);

    useEffect(() => {
      if (ended.current === props.activation) {
        return;
      }
      if (failure !== NO_FAILURE) {
        ended.current = props.activation;
        notify?.({ level: 'error', message: describeError(failure), cause: failure });
        setOpen?.(false);
      } else if (settled) {
        ended.current = props.activation;
        setOpen?.(false);
      }
    }, [props.activation, failure, settled, notify, setOpen]);

    if (failure !== NO_FAILURE) {
      throw failure;
    }
    return elementResult({ '@element/fragment': { children: [] } }, context);
  },
};

export default actionReducer;
