import { NEVER, Subject, switchAll, type Observable } from 'rxjs';
import {
  contextStateKey,
  type ExprContextStateInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/context_state/context_state_schema.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';

/**
 * `@expr/context_state`: the writable `Subject` behind the context slot named
 * by `key`, by identity, so a consumer can read and write the shared binding.
 * When the slot holds a computed value, `output$` is the read-only value
 * stream instead. An undeclared `key` throws `ContextKeyNotFoundError`.
 *
 * `output$` follows the binding found by the latest `next`. Each call peeks the
 * slot again so a rebound slot uses its current subject.
 *
 * `next` throws a promise-less `BlockSuspendSignal` while the slot is declared
 * but unpublished. The `extend` pass retries after publishing the slot. The
 * signal's `retry$` is the slot, which emits when the slot is published and
 * lets retries outside the `extend` pass wait for publication.
 */
class ContextStateExpression extends ExpressionInstance<ExprContextStateInput, unknown> {
  private current: Observable<unknown> = NEVER;
  private sources$: Observable<Observable<unknown>> | null = null;
  private inner: Observable<unknown> | null = null;

  get output$(): Observable<unknown> {
    return this.current;
  }

  next(input: ExprContextStateInput): void {
    const sources$ = this.env.context.get(contextStateKey(input));
    // `context.get` returns a ReplaySubject(1) of the current source, so a
    // synchronous peek yields the binding without a live subscription.
    let inner: Observable<unknown> | undefined;
    sources$
      .subscribe((source) => {
        inner = source;
      })
      .unsubscribe();
    if (inner === undefined) {
      throw new BlockSuspendSignal(null, sources$);
    }
    if (sources$ === this.sources$ && inner === this.inner) {
      return;
    }
    this.sources$ = sources$;
    this.inner = inner;
    this.current = inner instanceof Subject ? inner : sources$.pipe(switchAll());
  }

  dispose(): void {}
}

export default ContextStateExpression;
