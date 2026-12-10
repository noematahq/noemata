import { BehaviorSubject, of } from 'rxjs';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import {
  triggerableAriaHasPopup,
  triggerableArm,
  type Triggerable,
  type TriggerableAriaHasPopup,
  type TriggerableArm,
} from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { ActivationRegistryContext } from '../../runtime/activation_registry.ts';
import { isResolved } from '../../runtime/async_value.ts';
import { useAsyncValue } from '../../runtime/hooks/use_async_value.ts';
import { getCurrentHooks } from '../../runtime/hooks/hooks_context.ts';
import { useOptionalContext } from '../../runtime/hooks/use_context.ts';
import { useEffect } from '../../runtime/hooks/use_effect.ts';
import { useMemo } from '../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../runtime/hooks/use_observable.ts';
import { BLOCK_ACTION } from '../../runtime/node.ts';
import { useActionRun, type ActionActivation, type ActionRun } from './action/use_action_run.ts';
import { literalExtend } from './context/literal_extend.ts';

/** Sequence behind each trigger's registration id. */
let nextActivationSequence = 0;

/**
 * Builds the node mounted on activation. Surfaces are wrapped in a
 * `@block/context` that binds `fields` as literals. The action block binds
 * `fields` itself and restarts when `activation` changes. Both receive
 * `openExpr` as their open-state slot.
 */
export function triggerableDetail(
  arm: TriggerableArm,
  fields: Record<string, unknown>,
  openExpr: Expression,
  activation: number,
): Node {
  if ('action' in arm) {
    return { [BLOCK_ACTION]: [openExpr, { value: arm.action, fields, activation }] };
  }
  const { type, value: surfaceProps } = fromExternalVariant(arm.surface);
  return {
    '@block/context': {
      extend: literalExtend(fields),
      block: { [type]: [openExpr, surfaceProps] } as Block,
    },
  };
}

/**
 * How an activator reports an action. `notify` mounts the action as a detail
 * node: a failure goes to the host notifier and the engine error channel, and
 * the activation ends when the action settles or fails. `inline` runs the
 * action in the activator and returns the run in `run`, so the activator shows
 * its output and failure itself; the run is kept until the next activation or
 * `clear`.
 */
export type ActionReporting = 'notify' | 'inline';

/** State and callbacks for one triggerable selection. */
export interface TriggerableSelection<T> {
  /** Activate the triggerable for this selection. Absent without a trigger. */
  onActivate?: (selection: T) => void;
  /** ARIA `aria-haspopup` the activator should advertise. Absent for an action. */
  ariaHasPopup?: TriggerableAriaHasPopup;
  /** Whether a surface is open for the current selection. */
  ariaExpanded: boolean;
  /**
   * The selection-scoped node once a datum is selected: the surface, or the
   * action while it runs. `null` until an activation.
   */
  detail: Node | null;
  /** `detail` as the activator's children: empty until an activation. */
  children: Node[];
  /** The current selection, `null` until an activation (and after close). */
  selected: T | null;
  /** The selection over time — for an `as` output derived from it. */
  selected$: BehaviorSubject<T | null>;
  /** Whether an action is running for the current selection. */
  busy: boolean;
  /** The action's run with `inline` reporting, or `null` without one. */
  run: ActionRun | null;
  /** Clears the selection, which closes a surface and drops an inline run. */
  clear(): void;
}

/**
 * Activates a surface or evaluates an action with the selection's fields in
 * scope. Closing a surface or settling an action clears the selection. An
 * activation while an action runs replaces it with the new selection.
 * `rowOf` returns the fields to bind; pass a module-level function to keep the
 * detail memo stable.
 *
 * `sample` returns the selection a headless render uses to open the trigger's
 * surface once, or `null` when no datum is available. Pass `null` when no
 * representative selection exists, such as for a form submit whose values
 * come from user input. When the engine root has an `ActivationRegistry`, this
 * hook registers surfaces with it. Actions are not registered because
 * `noemata test` does not run commands.
 */
export function useTriggerableSelection<T>(
  trigger: Triggerable | undefined,
  rowOf: (selection: T) => Record<string, unknown>,
  sample: (() => T | null) | null,
  reporting: ActionReporting,
): TriggerableSelection<T> {
  const arm = useMemo<TriggerableArm | undefined>(
    () => (trigger === undefined ? undefined : triggerableArm(trigger)),
    [trigger],
  );
  const open$ = useMemo(() => new BehaviorSubject<boolean>(false), []);
  const selected$ = useMemo(() => new BehaviorSubject<T | null>(null), []);
  const activation$ = useMemo(() => new BehaviorSubject<number>(0), []);

  useEffect(() => {
    const sub = open$.subscribe((isOpen) => {
      if (!isOpen && selected$.value !== null) {
        selected$.next(null);
      }
    });
    return () => sub.unsubscribe();
  }, [open$, selected$]);

  useEffect(() => {
    if (!arm && open$.value) {
      open$.next(false);
    }
  }, [arm, open$]);

  const selected = useAsyncValue(useObservable(selected$));
  const activation = useAsyncValue(useObservable(activation$)) ?? 0;

  const onActivate = useMemo(
    () =>
      arm
        ? (selection: T) => {
            activation$.next(activation$.value + 1);
            selected$.next(selection);
            open$.next(true);
          }
        : undefined,
    [arm, open$, selected$, activation$],
  );

  const registryValue = useOptionalContext(ActivationRegistryContext);
  const registry = isResolved(registryValue) ? registryValue.value : undefined;
  const nodeId = getCurrentHooks().id;
  const activationId = useMemo(() => `${nodeId}#${nextActivationSequence++}`, [nodeId]);
  useEffect(() => {
    if (registry === undefined || onActivate === undefined || sample === null || !arm) {
      return;
    }
    if (!('surface' in arm)) {
      return;
    }
    return registry.register({
      id: activationId,
      nodeId,
      activate: () => {
        const selection = sample();
        if (selection === null) {
          return false;
        }
        onActivate(selection);
        return true;
      },
      deactivate: () => open$.next(false),
    });
  }, [registry, onActivate, sample, arm, activationId, nodeId, open$]);

  const ariaHasPopup = useMemo(() => (arm ? triggerableAriaHasPopup(arm) : undefined), [arm]);
  const openExpr = useMemo(() => expr('@expr/raw', open$), [open$]);

  const inlineAction =
    reporting === 'inline' && arm !== undefined && 'action' in arm ? arm.action : null;
  const run = useActionRun(
    inlineAction,
    useMemo(
      (): ActionActivation | null =>
        inlineAction === null || selected === null
          ? null
          : {
              key: String(activation),
              context: new Map(
                Object.entries(rowOf(selected)).map(([name, value]) => [name, of(value)]),
              ),
            },
      [inlineAction, selected, rowOf, activation],
    ),
  );

  const detail = useMemo(
    (): Node | null =>
      arm && selected !== null && inlineAction === null
        ? triggerableDetail(arm, rowOf(selected), openExpr, activation)
        : null,
    [arm, selected, rowOf, openExpr, activation, inlineAction],
  );
  const children = useMemo(() => (detail === null ? [] : [detail]), [detail]);
  const clear = useMemo(() => () => open$.next(false), [open$]);

  return {
    onActivate,
    ariaHasPopup,
    ariaExpanded: ariaHasPopup !== undefined && selected !== null,
    detail,
    children,
    selected,
    selected$,
    busy:
      inlineAction === null
        ? arm !== undefined && 'action' in arm && selected !== null
        : run.running,
    run: inlineAction === null ? null : run,
    clear,
  };
}
