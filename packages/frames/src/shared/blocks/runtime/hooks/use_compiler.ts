import type { Observable } from 'rxjs';
import { isPromise } from '@noemata/std/is_promise.ts';
import type { BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextKeyLike } from '../context/context_key.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { BlockSuspendSignal } from '../engine_errors.ts';
import type { ExpressionInstanceClass } from '../expressions/expression_instance.ts';
import type { Registry } from '../registry.ts';
import { ExpressionBridge } from './expression_bridge.ts';
import type { Hooks } from './hooks.ts';
import { getCurrentHooks } from './hooks_context.ts';
import { readExpressionRegistry } from './scope_expression_environment.ts';

export type ExpressionCompilationContext =
  Map<ContextKeyLike, Observable<unknown>> | ReadableContext;

/**
 * Compile function returned by `useCompiler()`.
 *
 * Each call evaluates the expression in the {@link ExpressionBridge} of its
 * compile key.
 *
 * The `key` parameter is optional. When omitted, a positional key
 * is auto-generated based on call order (same contract as hook
 * ordering). Use an explicit key when call sites are dynamic or
 * conditional.
 *
 * `context` is required. Forward the context of the calling expression when
 * compiling nested expressions. Reducers pass `useReadableContext()` for their
 * own scope. A `Map` applies an overlay to the calling hooks scope. The
 * instance reads the resulting context as `env.context`.
 *
 * `T` is what the compiled expression *yields*, inferred from the argument —
 * `compile(props.empty, context)` on an `ExpressibleStringOrBlock` gives `Observable<string | Block>`.
 * That is why the input is {@link BindableInput} (`Expression | T`) and not
 * `AbstractExpression | T`: a bare `Expression` has a home in the first arm, so
 * only the value arm feeds `T`. There is deliberately no untyped overload —
 * one taking `BindableInput<unknown>` would be `unknown`, would match every
 * call, and would collapse every result to `Observable<unknown>`.
 */
export type CompileFn = {
  // A bare `Expression` says nothing about what it yields, and `T` would
  // otherwise infer as `Expression` itself. Matching it first pins the result to
  // `unknown`, so a caller that knows better passes an explicit type argument
  // (which skips these non-generic overloads).
  (expression: Expression, context: ExpressionCompilationContext): Observable<unknown>;
  (key: string, expression: Expression, context: ExpressionCompilationContext): Observable<unknown>;
  <T = unknown>(expression: BindableInput<T>, context: ExpressionCompilationContext): Observable<T>;
  <T = unknown>(
    key: string,
    expression: BindableInput<T>,
    context: ExpressionCompilationContext,
  ): Observable<T>;
};

/**
 * Returns a `compile` function that evaluates expressions with the
 * `ExpressionRegistry` from context. Each compile key of **the scope that
 * called `useCompiler`** holds one {@link ExpressionBridge}.
 *
 * That scope decides how long an evaluated expression's instance lives, and
 * it is the call site's to choose:
 *
 * - Called from a reducer body, the instance lives as long as the node.
 * - Called inside a `useMemo`, it lives as long as that memo's scope — which
 *   survives a dep change (the memo re-cycles) and goes when the node does.
 * - Called inside a `useMemoArray` callback, it lives as long
 *   as that slot, and resets when the item in the slot is replaced — so state
 *   cannot carry from one expression to a different one that shifted into the
 *   same position (`useCompiledExpressions` relies on this).
 *
 * Each scope has one compile function, created by the first `useCompiler()`
 * call in it, so its identity is stable for the scope's lifetime. The first call
 * also reads the expression registry from the scope's context, which must
 * replay it synchronously. The scope keeps that registry if the context later
 * replaces it. Child scopes reuse the registry their parent read.
 *
 * A key keeps one instance while calls use the same expression type and
 * compile context. Changed inputs reach that instance through `next(input)`,
 * and its output observable keeps its identity. A changed type or context
 * replaces the instance. The scope disposes instances when it is disposed.
 *
 * @throws BlockSuspendSignal while the module of the expression's type loads.
 * @throws ExpressionError when the instance throws while receiving its input.
 */
export function useCompiler(): CompileFn {
  // Captured here, at hook time — `compile` is called from stream callbacks too
  // (`@block/option` resolves its items inside a `switchMap`), where no cycle is
  // active and there is no "current" scope to ask for.
  return compilerOf(getCurrentHooks());
}

/** The compile function of `hooks`, as {@link useCompiler} returns it while `hooks` is current. */
export function compilerOf(hooks: Hooks): CompileFn {
  return hooks.compiler(readExpressionRegistry, createCompileFunction);
}

/** Returns the compile function of `hooks`, which compiles with `registry`. */
function createCompileFunction(
  hooks: Hooks,
  registry: Registry<ExpressionInstanceClass>,
): CompileFn {
  return <T>(
    ...args:
      | [expression: BindableInput<T>, context: ExpressionCompilationContext]
      | [key: string, expression: BindableInput<T>, context: ExpressionCompilationContext]
  ): Observable<T> => {
    let key: string;
    let expression: BindableInput<T>;
    let compilationContext: ExpressionCompilationContext;

    if (args.length === 3) {
      key = args[0];
      expression = args[1];
      compilationContext = args[2];
    } else {
      key = `$auto:${hooks.nextAutoCompileIndex()}`;
      expression = args[0];
      compilationContext = args[1];
    }

    if (!isExpression(expression)) {
      expression = { '@expr/literal': expression };
    }

    const { type } = parseExpression(expression);

    const entry = registry.get(type);
    if (isPromise(entry)) {
      throw new BlockSuspendSignal(entry);
    }

    const bridge = hooks.expressionBridge(key, createBridge);
    // Paused as a cycle pauses them: `compile` also runs from stream callbacks,
    // and an execution the instance starts in `next` must not invalidate the
    // zone from inside the call.
    hooks.zone.pauseNotifications();
    try {
      return bridge.evaluate(compilationContext, expression, type) as Observable<T>;
    } finally {
      hooks.zone.resumeNotifications();
    }
  };
}

function createBridge(hooks: Hooks): ExpressionBridge {
  return new ExpressionBridge(hooks);
}
