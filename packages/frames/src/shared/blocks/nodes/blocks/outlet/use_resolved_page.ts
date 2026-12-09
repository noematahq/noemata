import { catchError, from, map, of, switchMap } from 'rxjs';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { PageResolution } from '../../../../db/frame_resolver.ts';
import { TEMPLATE_REGISTRY_KEY } from '../../../../templates/template_registry.ts';
import { FrameResolverContext } from '../../../runtime/db_runtime_context.ts';
import { ContextKeyNotFoundError } from '../../../runtime/context/context_errors.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';

/** A page resolve carried as a value, so a failure keeps the stream alive. */
type ResolveOutcome = { resolution: PageResolution } | { error: unknown };

/**
 * Resolve a route's page — its document and template registry — without
 * resolving a view for it, suspending until ready. `null` when no route is
 * given, so a block that only sometimes renders a page can call it
 * unconditionally rather than gating a hook on a value.
 *
 * The frame half of this is `useResolvedFrame`, and the two share the shape
 * deliberately: both fold the resolver's revision signal into the resolve so an
 * edit re-resolves in place, and both carry a failure as a value rather than a
 * stream error so the next revision tick can recover.
 */
export function useResolvedPage(routeId: string | undefined): PageResolution | null {
  const resolver = useAsyncValue(useOptionalContext(FrameResolverContext));
  const readableContext = useReadableContext();

  const outcome = useAsyncValue(
    useObservable(
      useMemo(() => {
        if (routeId === undefined) {
          return of(null);
        }
        if (!resolver) {
          throw new ContextKeyNotFoundError(FrameResolverContext, readableContext);
        }
        return resolver.revision$(routeId).pipe(
          switchMap(() =>
            from(resolver.resolvePage(routeId)).pipe(
              map((resolution): ResolveOutcome => ({ resolution })),
              catchError((error: unknown) => of<ResolveOutcome>({ error })),
            ),
          ),
          abortableShareReplay(),
        );
      }, [resolver, routeId, readableContext]),
    ),
  );

  if (outcome && 'error' in outcome) {
    throw outcome.error;
  }
  return outcome?.resolution ?? null;
}

/**
 * The context entry a resolved page contributes: its own template registry, so
 * a section's `@block/use` / `@expr/use` refs resolve against the files its page
 * pulls in, and so a node authored in it resolves its source location back to
 * it.
 *
 * The frame slots stay the host's — that is what "renders against its page's
 * view" means.
 */
export function pageContextEntries(page: PageResolution): Record<string, Expression> {
  return { [TEMPLATE_REGISTRY_KEY]: expr('@expr/literal', page.templateRegistry) };
}
