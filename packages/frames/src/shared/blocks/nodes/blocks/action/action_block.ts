import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { describeError } from '@noemata/std/error.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import type { BLOCK_ACTION } from '../../../runtime/node.ts';
import { useNotify } from '../../../runtime/notifications.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { literalExtend } from '../context/literal_extend.ts';
import { usePublishContext } from '../context/use_extended_values.ts';
import { useActionRun } from './use_action_run.ts';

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
 * A node is used so that a failure errors this node, which the engine reports
 * against the activator, instead of erroring the activator itself. An
 * activator that reports failures inline runs the action with
 * {@link useActionRun} instead.
 */
export type BlockAction = { [BLOCK_ACTION]: [Expression, BlockActionProps] };

/**
 * Evaluates `value` with {@link useActionRun} and ends the activation when the
 * run succeeds or fails. Failures are sent to the host notifier, end the
 * activation, and are thrown for the engine error channel to attribute to the
 * activator.
 */
const actionReducer: Reducer<[Expression, BlockActionProps]> = {
  reduce([openExpr, props]) {
    const [, setOpen] = useBindableState<boolean>(openExpr, false);
    const extend = useMemo(() => literalExtend(props.fields), [props.fields]);
    const context = usePublishContext(extend);
    const activation = useMemo(
      () => ({ key: String(props.activation), context }),
      [props.activation, context],
    );
    const run = useActionRun(props.value, activation);
    const notify = useNotify();
    // One report per activation: a failed compile throws again on every cycle.
    const ended = useRef<number | null>(null);

    useEffect(() => {
      if (ended.current === props.activation) {
        return;
      }
      if (run.error !== null) {
        ended.current = props.activation;
        notify?.({ level: 'error', message: describeError(run.error), cause: run.error });
        setOpen?.(false);
      } else if (run.succeeded) {
        ended.current = props.activation;
        setOpen?.(false);
      }
    }, [props.activation, run.error, run.succeeded, notify, setOpen]);

    if (run.error !== null) {
      throw run.error;
    }
    return elementResult({ '@element/fragment': { children: [] } }, context);
  },
};

export default actionReducer;
