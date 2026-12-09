import type { Observable } from 'rxjs';
import { carryComparison } from '@noemata/std/timerange/timerange_comparison.ts';
import type { AbsoluteTimerange, Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { peekContext } from '../../runtime/context/peek_context.ts';
import type { ReadableContext } from '../../runtime/context/readable_context.ts';
import { useOptionalContext$ } from '../../runtime/hooks/use_context.ts';
import { useMemo } from '../../runtime/hooks/use_memo.ts';
import { useReadableContext } from '../../runtime/hooks/use_readable_context.ts';
import { useSubject$ } from '../../runtime/hooks/use_subject.ts';
import { TimerangeContext } from '../../runtime/timerange_context.ts';

/**
 * A writer for the {@link TimerangeContext} window, or `undefined` when no
 * timerange binding is in scope. A written window keeps the current comparison
 * offset, matched to its width by `carryComparison`. The writer reads the
 * current window when it writes, without a value subscription, so its block
 * doesn't re-cycle on every range change.
 *
 * Reserved for block reducers. It unwraps the slot during compile, which a
 * reducer can do safely — a block renders only after its enclosing context has
 * published — but an expression compiler in an `extend` map cannot. Readers use
 * {@link useTimerange$}.
 */
export function useTimerangeWriter(): ((window: AbsoluteTimerange) => void) | undefined {
  const scope = useReadableContext();
  const subject$ = useSubject$(TimerangeContext, scope);
  return useMemo(() => {
    if (!subject$) {
      return undefined;
    }
    return (window: AbsoluteTimerange) => {
      subject$.next(carryComparison(window, peekContext(scope, TimerangeContext)));
    };
  }, [subject$, scope]);
}

/**
 * The current timerange as a stream, emitting `undefined` when no timerange
 * binding is in scope.
 *
 * Read straight off the context rather than through the binding's subject, so
 * nothing is unwrapped during compile: an `@expr/autocomplete` authored beside
 * the `_timerange` it reads would otherwise park on the slot its own
 * `@block/context` has declared but not yet published.
 */
export function useTimerange$(context?: ReadableContext): Observable<Timerange | undefined> {
  return useOptionalContext$(TimerangeContext, context);
}
