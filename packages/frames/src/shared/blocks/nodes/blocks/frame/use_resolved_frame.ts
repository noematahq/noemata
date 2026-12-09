import { Observable, of, switchMap } from 'rxjs';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { FrameReference } from '@noemata/frames-schema/blocks/nodes/blocks/frame/frame_schema.ts';
import { useOptionalTemplateRegistry } from '../../../../templates/use_template_registry.ts';
import type {
  FrameResolver,
  PageRuntime,
  PageRuntimeLease,
} from '../../../../db/frame_resolver.ts';
import { LocalDependencyError } from '../../../../store/local_dependency_errors.ts';
import { encodeFrameIdSegments } from '../../../../store/frame_id.ts';
import { resolveFrameLinkTarget } from '../../../../store/link_target.ts';
import {
  createTemplateRegistry,
  TEMPLATE_REGISTRY_KEY,
  type TemplateRegistry,
} from '../../../../templates/template_registry.ts';
import { frameParamsContextExtend } from '../../../frame_params_context.ts';
import {
  describeRootFrame,
  FRAME_RUNTIME_KEY,
  FrameResolverContext,
  RootFrameContext,
} from '../../../runtime/db_runtime_context.ts';
import { ContextKeyNotFoundError } from '../../../runtime/context/context_errors.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { timerangeScopeEntries, urlStateTimerange } from '../../seed_timerange.ts';
import { TimerangeClockContext } from '../../../runtime/timerange_clock.ts';

/**
 * The result of a frame resolve carried as a value: either the lease of the
 * resolved {@link PageRuntime} or the `error` resolving threw. Carrying the failure
 * as a value (not a stream error) keeps the revision-driven observable alive so
 * a broken frame can recover on the next edit.
 */
type ResolveOutcome = { lease: PageRuntimeLease } | { error: unknown };

/**
 * The leases that one mounted frame reference holds: the lease of the runtime
 * that its latest cycle rendered, the lease of the runtime before that one,
 * and the lease of a later resolution from its delivery until a cycle adopts
 * it.
 *
 * A cycle that adopts a runtime does not release the runtime it replaces.
 * The frame's descendants receive the next runtime through the context after
 * that cycle, and a reader outside the engine cycle, such as a rendered
 * element or a lookup in flight, holds the replaced runtime for longer. The
 * replaced runtime is released at the adoption after the next one and at
 * unmount, so a mounted frame reference holds at most two runtimes. A reader
 * of a replaced runtime that is still in flight at that second adoption reads
 * disposed instance nodes, and a read that builds a kept value then throws
 * `NodeHostDisposedError`.
 *
 * The object holds the adopted runtime and reads no runtime from the lease
 * it replaced. That lease retains no instance node once the node host that
 * granted it is disposed, as when the app replaces its store.
 */
class MountedFrameLeases implements Disposable {
  #adopted: PageRuntimeLease | null = null;
  /** The runtime of {@link #adopted}, read once when the lease is adopted. */
  #runtime: PageRuntime | null = null;
  #superseded: PageRuntimeLease | null = null;
  #delivered: PageRuntimeLease | null = null;

  /**
   * Takes the lease of an outcome that the resolve stream is about to emit,
   * `null` for a failed resolve, and releases a delivered lease that no cycle
   * adopted.
   */
  deliver(lease: PageRuntimeLease | null): void {
    this.#delivered?.[Symbol.dispose]();
    this.#delivered = lease;
  }

  /**
   * Makes `lease` the lease of the runtime that the current cycle renders,
   * `null` when the cycle renders no runtime, and returns that runtime. Keeps
   * the lease it replaces and releases the one that an earlier adoption
   * replaced.
   */
  adopt(lease: PageRuntimeLease | null): PageRuntime | null {
    if (this.#delivered !== lease) {
      this.#delivered?.[Symbol.dispose]();
    }
    this.#delivered = null;
    if (this.#adopted !== lease) {
      this.#superseded?.[Symbol.dispose]();
      this.#superseded = this.#adopted;
      this.#adopted = lease;
      this.#runtime = lease?.runtime ?? null;
    }
    return this.#runtime;
  }

  [Symbol.dispose](): void {
    this.deliver(null);
    this.#superseded?.[Symbol.dispose]();
    this.#superseded = null;
    this.#adopted?.[Symbol.dispose]();
    this.#adopted = null;
    this.#runtime = null;
  }
}

/**
 * Emits the outcome of one resolve of `frameId` and completes. It hands the
 * lease to `leases` before it emits, and releases the lease of a resolve that
 * settles after the subscription ended.
 */
function resolveOutcome(
  resolver: FrameResolver,
  frameId: string,
  query: Record<string, string>,
  leases: MountedFrameLeases,
): Observable<ResolveOutcome> {
  return new Observable((subscriber) => {
    const emit = (outcome: ResolveOutcome): void => {
      leases.deliver('lease' in outcome ? outcome.lease : null);
      subscriber.next(outcome);
      subscriber.complete();
    };
    resolver.resolve(frameId, query).then(
      (lease) => {
        if (subscriber.closed) {
          lease[Symbol.dispose]();
        } else {
          emit({ lease });
        }
      },
      (error: unknown) => {
        if (!subscriber.closed) {
          emit({ error });
        }
      },
    );
  });
}

/**
 * Resolve a {@link FrameReference} (a bare id string, `{ id, params }`, or
 * `{ instance_id }`) into the {@link PageRuntime} of its route: the engine and the page instance,
 * which holds the seeded params — suspending until ready. Returns `null` when no reference is given,
 * so it can be called unconditionally from a block that only optionally borrows
 * a frame (`@block/context`) without gating a hook on a prop. When a reference
 * is given the {@link FrameResolverContext} and the root frame its host seeded
 * ({@link RootFrameContext}) must be in scope, mirroring `@block/frame`.
 *
 * The two forms differ in who owns the encoding: a route has its
 * `{Name}` segments substituted from decoded `params` and the result encoded
 * per segment here, while an **instance** id is already
 * `encodeFrameIdSegments` output and is passed to the resolver verbatim.
 * Re-encoding one would double-escape it (`%2F` → `%252F`), and the store's
 * single decode would then bind a still-encoded param value.
 *
 * Shared by `@block/frame` and `@block/context` so both inject the same
 * `_frameRuntime` / `_templateRegistry` / param bindings — see
 * {@link frameContextEntries}.
 */
export function useResolvedFrame(frame: FrameReference | undefined): PageRuntime | null {
  // A bare string is shorthand for `{ route }`.
  const reference = typeof frame === 'string' ? { route: frame } : frame;
  const referencedFrameId = useAsyncValue(
    useExpressionValue<string>(
      reference && 'frame_id' in reference ? reference.frame_id : undefined,
    ),
  );
  const pattern = reference && 'route' in reference ? reference : undefined;
  const routeId = pattern?.route;
  const frameParams = pattern?.params;

  const resolver = useAsyncValue(useOptionalContext(FrameResolverContext));
  const root = useAsyncValue(useOptionalContext(RootFrameContext));
  const readableContext = useReadableContext();
  // Resolve every param expression in a single suspension point (parallel),
  // each in its own keyed scope so the param set can vary across cycles.
  const paramEntries = Object.entries(frameParams ?? {});
  const scopes = useKeyedScopes(paramEntries.map(([key]) => key));
  const paramValues = useAsyncValue(
    paramEntries.map(([key, value]) => scopes.run(key, () => useExpressionValue<string>(value))),
  );
  // Collision-safe stable identity: JSON over the resolved [key, value] pairs,
  // so `params` only changes when a key or value actually does.
  const paramSignature = JSON.stringify(paramEntries.map(([key], i) => [key, paramValues[i]]));
  const params = useMemo(
    () => Object.fromEntries(paramEntries.map(([key], i) => [key, paramValues[i]!])),
    [paramSignature],
  );

  const target = useMemo(
    () => (routeId ? resolveFrameLinkTarget(routeId, params) : undefined),
    [routeId, params],
  );
  // A frame id is already segment-encoded; only the route form has `{Name}`
  // segments to substitute and raw param values to encode.
  const frameId = useMemo(
    () => referencedFrameId ?? (target ? encodeFrameIdSegments(target.segments) : undefined),
    [referencedFrameId, target],
  );
  // Params a route did not consume become the resolved frame's query
  // params; a frame id carries none.
  const query = useMemo(() => target?.query ?? {}, [target]);

  // The leases live with the hook: its removal, at unmount or when the node
  // errors, releases them.
  const leases = useMemo(() => new MountedFrameLeases(), []);
  useEffect(() => () => leases[Symbol.dispose](), [leases]);

  // Fold the resolver's frame-HMR signal into the resolve: a revision tick
  // (this frame's definition or a dependency changed on disk) re-fires
  // `resolve` with a fresh `FrameRuntime`, so the frame hot-reloads *in place*
  // (the engine reconciles the tree; no remount). A failed resolve is carried
  // as `{ error }` — a value, not a stream error — so the observable stays
  // alive and the *next* revision tick can recover a broken frame; the render
  // rethrows it below so a broken frame still surfaces.
  const outcome = useAsyncValue(
    useObservable(
      useMemo(() => {
        if (frameId === undefined) {
          return of(null);
        }
        if (!resolver) {
          throw new ContextKeyNotFoundError(FrameResolverContext, readableContext);
        }
        return resolver.revision$(frameId).pipe(
          switchMap(() => resolveOutcome(resolver, frameId, query, leases)),
          abortableShareReplay(),
        );
      }, [resolver, frameId, query, readableContext, leases]),
    ),
  );

  const lease = outcome !== null && 'lease' in outcome ? outcome.lease : null;
  const resolution = leases.adopt(lease);
  if (outcome && 'error' in outcome) {
    throw outcome.error;
  }
  if (resolution !== null) {
    if (root === undefined) {
      throw new ContextKeyNotFoundError(RootFrameContext, readableContext);
    }
    // The host selects the root frame. Only nested frame references need this guard.
    if (resolution.frame.local && !root.local) {
      throw new LocalDependencyError(frameId!, describeRootFrame(root));
    }
  }
  return resolution;
}

/**
 * The `_timerange` seed a frame boundary contributes: the URL-synced window
 * whose initial value is the route's chain-inherited
 * `settings.default_timerange` (or the built-in one when nothing declares it).
 * This is the only place a window is seeded from a route, so a render with no
 * page at all — a Markdown file's `@block/*` cells — gets one too, instead of
 * compiling queries with no time predicate.
 *
 * Seeds only when nothing upstream already provides `_timerange`, so a nested
 * `@block/frame` — a panel borrowing another frame's view — reacts to its
 * host's window instead of resetting it.
 *
 * When the host seeds a `TimerangeClock`, relative bounds in the frame default
 * and URL resolve against the clock's instant. The picker and its refresh
 * button set the clock to the current time.
 */
export function useFrameTimerangeEntries(resolved: PageRuntime | null): Record<string, Expression> {
  const context = useReadableContext();
  const seeds = resolved !== null && !context.has(TIMERANGE_CONTEXT_KEY);
  const defaultTimerange = resolved?.frame.settings.default_timerange;
  const clock = useAsyncValue(useOptionalContext(TimerangeClockContext));
  // Keyed on the window's *value*, not `resolved`'s identity: a frame-HMR tick
  // resolves a new runtime (and re-parses the definition), so an identity
  // dep would rebuild the seed for an unchanged window — recompiling a live
  // `@expr/url_state` whose replacement the context then discards, after its URL
  // subscription has already been torn down.
  const signature = JSON.stringify(defaultTimerange ?? null);
  return useMemo(() => {
    const entries: Record<string, Expression> = {};
    if (seeds) {
      Object.assign(entries, timerangeScopeEntries(urlStateTimerange(defaultTimerange), clock));
    }
    return entries;
  }, [seeds, signature, clock]);
}

/**
 * Borrowing a view preserves the template scope of the authored child. Without
 * an ambient registry, the frame's own registry is the one its page instance
 * keeps, so an embedded `@block/use` resolves cross-file templates.
 */
export function useFrameTemplateRegistry(resolved: PageRuntime | null): TemplateRegistry | null {
  const ambient = useOptionalTemplateRegistry();
  return resolved === null ? null : (ambient ?? resolved.frame.templates(createTemplateRegistry));
}

/**
 * Returns the reserved context entries for a resolved frame. These entries
 * stay separate from seeded params, which an authored `extend` can override.
 * `templateRegistry` comes from {@link useFrameTemplateRegistry}.
 */
export function frameEngineContextEntries(
  resolved: PageRuntime,
  templateRegistry: TemplateRegistry,
): Record<string, Expression> {
  return {
    [FRAME_RUNTIME_KEY]: expr('@expr/literal', resolved),
    [TEMPLATE_REGISTRY_KEY]: expr('@expr/literal', templateRegistry),
  };
}

/**
 * Build the `@block/context` extend entries that inject a resolved frame —
 * the engine slots plus one literal per seeded param. Injected the same way
 * `_timerange` / `_filter` are (an `@expr/literal` in an extend map), so
 * descendants below resolve the frame's view and params.
 */
export function frameContextEntries(
  resolved: PageRuntime,
  templateRegistry: TemplateRegistry,
): Record<string, Expression> {
  return {
    ...frameEngineContextEntries(resolved, templateRegistry),
    ...frameParamsContextExtend(resolved.frame.params),
  };
}
