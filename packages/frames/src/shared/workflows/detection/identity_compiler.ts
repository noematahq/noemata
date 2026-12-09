import {
  combineLatest,
  defer,
  firstValueFrom,
  fromEvent,
  map,
  shareReplay,
  switchMap,
  takeUntil,
  of,
} from 'rxjs';
import { abortError } from '@noemata/std/abort.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { Table } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedIdentityInitialization } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import { ScopeOverlay } from '../../blocks/runtime/context/scope_overlay.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { TimerangeContext } from '../../blocks/runtime/timerange_context.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { expectTable } from '../../values/lift.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from '../runtime/run_context.ts';
import { WorkflowExpressionOutsideRunError } from '../runtime/workflow_runtime_errors.ts';
import { identityInitializationRange, identitySeedRange } from './identity_initialization_range.ts';

/** Occurrence-scoped inputs and cancellation for the stateful identity variants. */
export interface IdentityEvaluation {
  run: WorkflowRunContextValue;
  window: Timerange;
  intervalMs: number;
  /** The history a seed reads: the horizon before the window end, capped by the run's lookback limit. */
  seedRange(horizonMs: number): Timerange;
  initializationRange(
    initialization: ResolvedIdentityInitialization | undefined,
    horizonMs: number,
  ): number;
  query(expression: Expression, window: Timerange): Promise<Table>;
}

/** Bind an identity algorithm to the workflow's fixed occurrence and expression evaluator. */
export function identityCompiler<Props>(
  type: string,
  evaluate: (props: Props, evaluation: IdentityEvaluation) => Promise<Table>,
): ExpressionInstanceClass<Props, Table> {
  return class IdentityExpression extends ExpressionInstance<Props, Table> {
    readonly output$ = new SwitchedOutput<Table>(this.env.owner);
    /** The slots of the queries in flight; each is disposed once its query settles. */
    private readonly queries = new Set<ExpressionSlot>();
    private input: Props | undefined = undefined;
    private hasInput = false;

    next(props: Props): void {
      if (this.hasInput && props === this.input) {
        return;
      }
      this.input = props;
      this.hasInput = true;
      const context = this.env.context;
      this.output$.next(
        combineLatest([
          optionalContextValue$(WorkflowRunContext, context),
          optionalContextValue$(TimerangeContext, context),
        ]).pipe(
          oneEmission(`${type}: occurrence inputs`),
          switchMap(([run, window]) => {
            if (run === undefined) {
              throw new WorkflowExpressionOutsideRunError(type);
            }
            if (window === undefined || run.intervalMs === null) {
              throw new DetectionConfigError(
                'an identity detection requires a scheduled occurrence window.',
              );
            }
            const intervalMs = run.intervalMs;
            return defer(() =>
              evaluate(props, {
                run,
                window,
                intervalMs,
                seedRange: (horizonMs) =>
                  identitySeedRange(window.end, horizonMs, run.lookbackLimitMs),
                initializationRange: (initialization, horizonMs) =>
                  identityInitializationRange(
                    initialization,
                    run.instance.view.route?.settings.default_timerange,
                    window.end,
                    horizonMs,
                  ),
                query: (expression, range) => this.query(expression, range, run.signal),
              }),
            );
          }),
          shareReplay({ bufferSize: 1, refCount: false }),
        ),
      );
    }

    dispose(): void {
      for (const slot of this.queries) {
        slot.dispose();
      }
      this.queries.clear();
      this.output$.complete();
    }

    /** Evaluates `expression` over `range` in a slot of its own and resolves its one table. */
    private async query(
      expression: Expression,
      range: Timerange,
      signal: AbortSignal,
    ): Promise<Table> {
      const slot = new ExpressionSlot(
        this.env.withContext(
          new ScopeOverlay(this.env.context, new Map([[TimerangeContext, of(range)]])),
        ),
      );
      this.queries.add(slot);
      try {
        slot.set(expression);
        return await firstValueFrom(
          slot.output$.pipe(
            map(expectTable),
            oneEmission(`${type}: identity query`),
            takeUntil(
              fromEvent(signal, 'abort').pipe(
                map(() => {
                  throw abortError();
                }),
              ),
            ),
          ),
        );
      } finally {
        if (this.queries.delete(slot)) {
          slot.dispose();
        }
      }
    }
  };
}
