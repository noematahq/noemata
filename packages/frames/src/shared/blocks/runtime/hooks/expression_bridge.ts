import type { Observable } from 'rxjs';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { RecordingContext } from '../context/recording_context.ts';
import { ScopeOverlay } from '../context/scope_overlay.ts';
import type { ExpressionEnvironment } from '../expressions/expression_environment.ts';
import { ExpressionSlot } from '../expressions/expression_slot.ts';
import { slotBinding$ } from '../../util/slot_binding.ts';
import type { Hooks } from './hooks.ts';
import { scopeExpressionEnvironment } from './scope_expression_environment.ts';
import type { ExpressionCompilationContext } from './use_compiler.ts';

/**
 * Evaluates the expressions that one `compile()` key of a hooks scope
 * compiles, in an {@link ExpressionSlot}.
 *
 * - A call with the same expression type and compile context passes the
 *   expression to the existing instance with `next(input)`. The returned
 *   observable keeps its identity, and the instance reuses the nested parts
 *   whose input is unchanged.
 * - A changed expression type gets a new slot, so block reducers read the new
 *   observable as a pending value (`useObservable`).
 * - A changed compile context gets a new slot in an environment that reads
 *   the new context.
 */
export class ExpressionBridge {
  private readonly owner: Hooks;
  private compilationContext: ExpressionCompilationContext | null = null;
  /** The environment that reads {@link compilationContext}, or `null` before the first call. */
  private env: ExpressionEnvironment | null = null;
  private slot: ExpressionSlot | null = null;
  private type: string | null = null;

  constructor(owner: Hooks) {
    this.owner = owner;
  }

  /**
   * Passes `expression`, whose parsed type is `type`, to the instance that
   * reads `compilationContext`, and returns the instance's output.
   *
   * @throws ExpressionError when the instance throws while receiving its input.
   */
  evaluate(
    compilationContext: ExpressionCompilationContext,
    expression: AbstractExpression,
    type: string,
  ): Observable<unknown> {
    let env = this.env;
    let slot = this.slot;
    if (env === null || compilationContext !== this.compilationContext) {
      env = scopeExpressionEnvironment(this.owner).withContext(
        compileContext(this.owner, compilationContext),
      );
      this.env = env;
      this.compilationContext = compilationContext;
      slot = null;
    }
    if (slot === null || type !== this.type) {
      this.slot?.dispose();
      slot = new ExpressionSlot(env);
      this.slot = slot;
      this.type = type;
    }
    // Set on every call: an instance may read its context again in `next`
    // (`@expr/context_state`). An expression whose `set` throws leaves the
    // slot unset, so the retry passes it again.
    slot.set(expression);
    return slotBinding$(slot);
  }

  dispose(): void {
    this.slot?.dispose();
    this.slot = null;
  }
}

/** The context an expression compiled by `hooks` with `compilationContext` reads. */
function compileContext(
  hooks: Hooks,
  compilationContext: ExpressionCompilationContext,
): ReadableContext {
  // A full-context override (e.g. `@block/context` compiling extends
  // against its child context) bypasses `hooks.context` — re-wrap it
  // with this node's read ledger so those reads are still attributed.
  // An override that is already recording (a per-entry sub-ledger from
  // `useExtendedValues`, chained to the node ledger) is kept as-is.
  return compilationContext instanceof Map
    ? new ScopeOverlay(hooks.context, compilationContext)
    : compilationContext instanceof RecordingContext
      ? compilationContext
      : hooks.context instanceof RecordingContext
        ? hooks.context.ledger.recording(compilationContext)
        : compilationContext;
}
