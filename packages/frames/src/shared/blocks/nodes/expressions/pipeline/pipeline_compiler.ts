import { BehaviorSubject, NEVER, Subject, type Observable } from 'rxjs';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  Expression,
  ExpressionOperator,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  isSetContextOperator,
  SET_CONTEXT_TYPE,
} from '@noemata/frames-schema/blocks/nodes/expressions/set_context/set_context_schema.ts';
import type { ExprPipelineInput } from '@noemata/frames-schema/blocks/nodes/expressions/pipeline/pipeline_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import type { SourceInput } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { shallowEqual } from '../../../util/shallow_equal.ts';
import { applyOperator } from '../apply_operator.ts';
import { rewriteSetContextEntries } from '../set_context/set_context_fold.ts';

const NO_STEPS: readonly ExpressionOperator[] = [];

/**
 * `@expr/pipeline` runs operators in order over the head's values.
 *
 * The head is evaluated in the `source` slot. Each head value runs the first
 * step in the `rest` slot, as a pipeline over the remaining steps, or in the
 * `context:from` and `scope` slots for a `@expr/set_context` step. A changed
 * step list re-runs the steps over the latest head value without re-running
 * the head. Without steps, the output is the head's, and a head `Subject` is
 * returned unwrapped.
 */
class PipelineExpression extends ExpressionInstance<ExprPipelineInput, unknown> {
  private readonly switched = new SwitchedOutput<unknown>(this.env.owner);
  private readonly source: ExpressionSlot<unknown>;
  private readonly rest: ExpressionSlot<unknown>;
  private readonly contextFrom: ExpressionSlot<unknown>;
  private readonly scope: ExpressionSlot<unknown>;
  private readonly steps$ = new BehaviorSubject<readonly ExpressionOperator[]>(NO_STEPS);
  private readonly stages: Stages;
  /** The output while the pipeline has steps: the steps run over each head value. */
  private readonly stepped$: Observable<unknown>;
  private input: ExprPipelineInput | null = null;
  private head: unknown = undefined;
  private steps: readonly ExpressionOperator[] = NO_STEPS;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.source = new ExpressionSlot<unknown>(env);
    this.rest = new ExpressionSlot<unknown>(env);
    this.contextFrom = new ExpressionSlot<unknown>(env);
    this.scope = new ExpressionSlot<unknown>(env);
    this.stages = new Stages(env);
    this.stepped$ = this.stages.switchMap([this.source, this.steps$], (value, steps) =>
      this.runSteps(value, steps),
    );
  }

  get output$(): Observable<unknown> {
    const head$ = this.steps.length === 0 ? this.source.current$ : null;
    return head$ instanceof Subject ? head$ : this.switched;
  }

  next(input: ExprPipelineInput): void {
    if (input === this.input) {
      return;
    }
    const [head, steps] = !Array.isArray(input)
      ? [input.from, input.steps]
      : input.length === 2 && 'steps' in input[1]
        ? [input[0], input[1].steps]
        : [input[0], input.slice(1) as ExpressionOperator[]];
    const first = this.input === null;
    const headChanged = first || head !== this.head;
    const stepsChanged = first || !shallowEqual(steps, this.steps);
    if (!first && headChanged && stepsChanged) {
      // Detached while both change, so neither the new head value meets the
      // old steps nor the old head value the new steps.
      this.switched.next(NEVER);
    }
    this.source.set(head);
    if (steps.length > 0 && stepsChanged) {
      this.steps$.next(steps);
    }
    this.switched.next(steps.length === 0 ? this.source.output$ : this.stepped$);
    this.head = head;
    this.steps = steps;
    this.input = input;
  }

  dispose(): void {
    this.source.dispose();
    this.rest.dispose();
    this.contextFrom.dispose();
    this.scope.dispose();
    this.steps$.complete();
    this.stages.dispose();
    this.switched.complete();
  }

  /** Runs `steps`, which hold at least one operator, over `value`. */
  private runSteps(value: unknown, steps: readonly ExpressionOperator[]): SourceInput<unknown> {
    const step = steps[0];
    const rest = steps.slice(1);
    const source: Expression = { '@expr/literal': value };
    if (isSetContextOperator(step)) {
      this.contextFrom.set(step[SET_CONTEXT_TYPE].from ?? source);
      return this.stages.switchMap([this.contextFrom], (selected) => {
        const from: Expression = { '@expr/literal': selected };
        this.scope.set({
          '@expr/context': {
            extend: rewriteSetContextEntries(step[SET_CONTEXT_TYPE].entries, from),
            expression: { '@expr/pipeline': { from, steps: rest } },
          },
        });
        return this.scope;
      });
    }
    this.rest.set({
      '@expr/pipeline': {
        from: applyOperator(step as AbstractExpression, source),
        steps: rest,
      },
    });
    return this.rest;
  }
}

export default PipelineExpression;
