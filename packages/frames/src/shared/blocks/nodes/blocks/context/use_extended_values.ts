import { BehaviorSubject, type Observable, of } from 'rxjs';
import { isPrimitive } from '@noemata/std-types/primitive.ts';
import { isExpression, type AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { CircularContextExtendSite } from '../../../runtime/context/context_errors.ts';
import { CircularContextExtendError } from '../../../runtime/context/context_errors.ts';
import { peekContext } from '../../../runtime/context/peek_context.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { guardCircularResolution } from '../../../runtime/context/circular_resolution.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useChildContext } from '../../../runtime/hooks/use_child_context.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { Context } from '../../../runtime/context/context.ts';
import type { ContextReadLedger } from '../../../runtime/context/context_read_ledger.ts';
import { EntryScope } from '../../../runtime/context/entry_scope.ts';
import { EntryRevalidationContext } from '../../../runtime/context/entry_revalidation.ts';
import { ScopeOverlay } from '../../../runtime/context/scope_overlay.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { RecordingContext } from '../../../runtime/context/recording_context.ts';
import { getCurrentHooks } from '../../../runtime/hooks/hooks_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

/**
 * Compile an `extend` map into context bindings, publishing each as it lands.
 *
 * @param context The context to declare and publish into. Must be a `Context`
 *   for siblings to resolve each other and for an entry's own key to fall
 *   through to the ancestors — a bare `ReadableContext` gets neither.
 * @param order The order entries compile and publish in. Defaults to the map's
 *   own key order, which JS hoists integer-like keys to the front of, so a
 *   caller whose map has keys that others resolve eagerly (the engine slots
 *   `@block/context` owns) passes an explicit order rather than trusting an
 *   authored key named `"0"` not to jump ahead of them.
 */
function useExtendedValues(
  context: ReadableContext,
  { extend, order }: { extend: ContextExtend; order?: readonly string[] },
) {
  const hooks = getCurrentHooks();
  const nodeLedger = hooks.context instanceof RecordingContext ? hooks.context.ledger : undefined;

  const keys = order ?? Object.keys(extend);
  const scope = useKeyedScopes(keys);

  const extendedValues = useMemo(
    () =>
      publishExtendEntries(context, keys, (key) =>
        scope.run(key, () => {
          // Memoized separately from the compile, and never throwing, so a
          // retry after a suspension reuses this exact object. The compiler's
          // hook scope is keyed on it — mint a fresh one each round and every
          // retry would discard the hook state (`@expr/state`'s subject, an
          // in-flight subscription) the retry depends on to make progress.
          const entryContext = useMemo(
            () => extendEntryContext(context, key, nodeLedger),
            [context, key, nodeLedger],
          );

          // `useCompiler` inside the entry's own scope, so what the entry
          // compiles is owned by the entry: dropping the key from `extend`
          // reclaims its compiled state instead of leaving it on the node.
          const compile = useCompiler();

          const input = extend[key];
          return useMemo(
            () =>
              publishedEntry(
                context,
                key,
                compile(key, extendEntryExpression(key, input), entryContext),
              ),
            [key, input, entryContext, compile],
          );
        }),
      ),
    [extend, order, context, nodeLedger],
  );

  return extendedValues;
}

/**
 * Declares `keys` in `context`, compiles each with `compileEntry`, and
 * publishes each binding as it lands. Returns the bindings by key.
 *
 * Every key is declared before any entry compiles, so an entry that reads a
 * sibling, even eagerly at compile time, subscribes the sibling's slot instead
 * of falling through to the parent chain. A suspended entry does not stop its
 * siblings, since compiling the rest can fill the slot it waits on; the
 * suspension is rethrown once every entry has compiled.
 *
 * @throws BlockSuspendSignal when an entry suspended.
 */
export function publishExtendEntries(
  context: ReadableContext,
  keys: readonly string[],
  compileEntry: (key: string) => Observable<unknown>,
): Record<string, Observable<unknown>> {
  if (context instanceof Context) {
    context.declare(keys);
  }

  const mapped: Record<string, Observable<unknown>> = {};
  let suspension: BlockSuspendSignal | undefined;
  let filledAfterSuspension = false;

  for (const key of keys) {
    let compiled: Observable<unknown>;
    try {
      compiled = compileEntry(key);
    } catch (error) {
      if (!BlockSuspendSignal.is(error)) {
        throw error;
      }
      // Prefer a signal that carries a promise: that promise is the engine's
      // only retry hook, and a promise-less one from a parked sibling read
      // would otherwise mask it and park the node for good.
      if (!suspension || (!suspension.promise && error.promise)) {
        suspension = error;
      }
      continue;
    }

    mapped[key] = compiled;
    // Published as it lands, not in one batch at the end: `usePublishContext`'s
    // effect never runs on a cycle that suspends, so a later entry resolving
    // this key eagerly would park on an empty slot forever.
    if (context instanceof Context) {
      const changed = context.publish(key, compiled);
      filledAfterSuspension ||= suspension !== undefined && changed;
    }
  }

  if (suspension) {
    // Zone notifications are paused for the whole cycle, so filling a slot
    // cannot wake the node by itself: a promise-less signal gets a resolved
    // promise so the engine schedules the retry. Gated on a source actually
    // changing, which bounds the retries at one per entry.
    throw !suspension.promise && filledAfterSuspension
      ? new BlockSuspendSignal(Promise.resolve())
      : suspension;
  }

  return mapped;
}

/**
 * The context the `extend` entry `key` of `context` compiles against. Its
 * reads are recorded in the entry's own sub-ledger of `nodeLedger`, so they
 * are attributed per entry (which keys this entry's expression depends on) as
 * well as to the node; capture uses this to carry a declaring expression along
 * with its dependencies. Under a `Context`, siblings resolve from `context`,
 * the entry's own key resolves from the ancestors, and the entry's queries
 * mark its revalidation instead of blocking the block's zone.
 */
export function extendEntryContext(
  context: ReadableContext,
  key: string,
  nodeLedger: ContextReadLedger | undefined,
): ReadableContext {
  if (!(context instanceof Context)) {
    return nodeLedger ? nodeLedger.entry(key).recording(context) : context;
  }
  const revalidation = context.revalidationOf(key);
  const scoped = new ScopeOverlay(
    new EntryScope(context, key),
    new Map([[EntryRevalidationContext, of(revalidation)]]),
  );
  return nodeLedger ? nodeLedger.entry(key, revalidation).recording(scoped) : scoped;
}

/**
 * The expression the `extend` entry `key` compiles: `input` itself, or an
 * `@expr/state` seeded with a primitive `input`.
 *
 * @throws Error when `input` is neither an expression nor a primitive value.
 */
export function extendEntryExpression(
  key: string,
  input: ContextExtend[string],
): AbstractExpression {
  const isValidPrimitive = isPrimitive(input) || (Array.isArray(input) && input.every(isPrimitive));

  if (!isExpression(input) && !isValidPrimitive) {
    throw new Error(
      `Invalid input for context extension at key "${key}". Expected an expression or a primitive value, but got ${JSON.stringify(
        input,
      )}`,
    );
  }

  return isExpression(input) ? input : { '@expr/state': { defaults: input } };
}

/**
 * The binding the `extend` entry `key` of `context` publishes for its compiled
 * output. A `BehaviorSubject` (from `@expr/state`) stays settable, so it is
 * published as-is; another output is guarded against circular resolution.
 */
export function publishedEntry(
  context: ReadableContext,
  key: string,
  compiled: Observable<unknown>,
): Observable<unknown> {
  if (compiled instanceof BehaviorSubject) {
    return compiled;
  }
  return guardCircularResolution(
    context,
    key,
    compiled,
    (path) => new CircularContextExtendError(path.map(String), describeExtendSite(context)),
  );
}

/**
 * Identify the cycling context for the error message — the frame it renders
 * under plus its own declared keys. Only runs on the error path, so the
 * context peek costs nothing in the happy path.
 */
function describeExtendSite(context: ReadableContext): CircularContextExtendSite {
  const frameRuntime = peekContext<FrameRuntime>(context, FrameRuntimeContext);
  const keys = [...context.debug().entries.keys()].map(String);
  return { frame: frameRuntime?.frame.stateKey, keys };
}

/**
 * Create a child context and publish an `extend` map into it — the three-step
 * recipe shared by every block `extend` site (`@block/context`, and any block
 * that publishes named outputs such as `@block/table`'s `as`): a fresh child
 * context, its bindings compiled by {@link useExtendedValues} (which publishes
 * each as it lands), and a closing `context.update` that owns which keys
 * survive the cycle. The `@expr/context` instance takes the same steps with
 * {@link publishExtendEntries}.
 *
 * Going through here is what gives an `extend` map its semantics — siblings
 * resolving each other, an entry's own key falling through to the ancestors,
 * publish-as-it-lands. A caller that hands {@link useExtendedValues} something
 * other than a `Context` silently gets none of them.
 *
 * @param parent The context the child descends from; defaults to the current
 *   hooks context. See {@link useChildContext}.
 */
export function usePublishContext(
  extend: ContextExtend,
  options?: { order?: readonly string[]; parent?: ReadableContext },
): Context {
  const context = useChildContext(options?.parent);
  const extendedValues = useExtendedValues(context, { extend, order: options?.order });
  useEffect(() => {
    context.update(extendedValues);
  }, [context, extendedValues]);
  return context;
}
