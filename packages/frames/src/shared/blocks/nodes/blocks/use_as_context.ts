import type { Observable } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type { Context } from '../../runtime/context/context.ts';
import { useBranchScope } from '../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../runtime/hooks/use_memo.ts';
import { usePublishContext } from './context/use_extended_values.ts';

/**
 * Publish a block's `as` outputs into a child context scoped to its own
 * subtree — the shared runtime half of {@link As} (the type/schema half lives
 * in `with_as.ts`). Any viz block that declares outputs uses this: supply the
 * resolved `mapping` (`resolveAs(...)`, i.e. output → context key) and a live
 * stream per output; each is bound under its key as an `@expr/raw`.
 *
 * `mapping` is `null` when the block has no `as`, in which case no context is
 * created. Keyed-scope gated so the context hooks — and the extra context
 * layer — only exist when `as` is present.
 */
export function useAsContext<Out extends string>(
  mapping: Map<Out, string> | null,
  sources: Record<Out, Observable<unknown>>,
): Context | null {
  const branch = useBranchScope(mapping ? 'as' : 'noas');
  return branch.run(() => (mapping ? usePublishedOutputs(mapping, sources) : null));
}

function usePublishedOutputs<Out extends string>(
  mapping: Map<Out, string>,
  sources: Record<Out, Observable<unknown>>,
): Context {
  const extend = useMemo<ContextExtend>(() => {
    const result: ContextExtend = {};
    for (const [output, key] of mapping) {
      result[key] = expr('@expr/raw', sources[output]);
    }
    return result;
  }, [mapping, sources]);
  return usePublishContext(extend);
}
