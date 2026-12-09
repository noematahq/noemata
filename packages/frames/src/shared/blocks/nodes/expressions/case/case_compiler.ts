import { distinctUntilChanged, ReplaySubject, type Observable } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type {
  ExprCaseInput,
  ExprCaseCondition,
} from '@noemata/frames-schema/blocks/nodes/expressions/case/case_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import type { ExpressionSlotValue } from '../../../runtime/expressions/expression_slot.ts';
import { ExpressionSlotList } from '../../../runtime/expressions/expression_slot_list.ts';
import {
  constantSource,
  type SourceStream,
} from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { ExprCaseBranchFromError } from './case_errors.ts';
import { caseConditionHolds, caseKeys, caseValue } from './case_value.ts';

/** No case matched and no `default` or `else` was authored. */
const NO_MATCH$: Observable<unknown> = constantSource(undefined);

/** The expressions and results of one `@expr/case` input, and how its values select a result. */
interface CasePlan {
  /** The `from` expressions, each read once. */
  tested: Expression[];
  /** The candidate results, followed by the `default`, `null`, or `else` results that are set. */
  results: ExpressionSlotValue<unknown>[];
  /** The index in `results` that the values of `tested` select, or -1 for none. */
  select(values: readonly unknown[]): number;
}

/**
 * `@expr/case`: the output of the result that the values of its `from`
 * expressions select.
 *
 * Subscribes to every `from` expression and switches to the selected result.
 * Unselected results are not subscribed.
 */
class CaseExpression extends ExpressionInstance<ExprCaseInput, unknown> {
  readonly output$: SourceStream<unknown>;
  private readonly tested: ExpressionSlotList<unknown>;
  private readonly results: ExpressionSlotList<unknown>;
  /** The plan of the latest input. */
  private readonly plan$ = new ReplaySubject<CasePlan>(1);
  /** The selected result stream; emits when the `from` slots change. */
  private readonly selection$ = new ReplaySubject<Observable<Observable<unknown>>>(1);
  private readonly stages: Stages;
  private input: ExprCaseInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.tested = new ExpressionSlotList<unknown>(env);
    this.results = new ExpressionSlotList<unknown>(env);
    this.stages = new Stages(env);
    // Select the result before subscribing to it, so a result being left does
    // not start query work for the new input.
    const selected = this.stages.switchMap([this.selection$], (selection) => selection);
    this.output$ = this.stages.switchMap([selected], (result) => result, {
      // Re-selecting the result already showing must not tear down and re-run its query.
      guard: distinctUntilChanged(),
      share: 'replay',
    });
  }

  next(input: ExprCaseInput): void {
    if (input === this.input) {
      return;
    }
    const plan = casePlan(input);
    if (this.tested.set(plan.tested) || this.input === null) {
      this.selection$.next(
        this.stages.map([this.plan$, ...this.tested.outputs$], (current, ...values) => {
          const index = (current as CasePlan).select(values);
          return index === -1 ? NO_MATCH$ : this.results.outputs$[index];
        }),
      );
    }
    this.results.set(plan.results);
    this.plan$.next(plan);
    this.input = input;
  }

  dispose(): void {
    this.tested.dispose();
    this.results.dispose();
    this.plan$.complete();
    this.selection$.complete();
    this.stages.dispose();
  }
}

/** Creates the {@link CasePlan} for `input`; throws when a `when` branch has no `from`. */
function casePlan(input: ExprCaseInput): CasePlan {
  if ('lookup' in input) {
    const { from, cases = {}, null: none, default: fallback } = input.lookup;
    const keys = Object.keys(cases);
    const results = keys.map((key) => cases[key]);
    // A map, never `in` or property access: a value can be user-supplied (a
    // url_state key), and those would match inherited `Object.prototype` members.
    const indexes = new Map(keys.map((key, index) => [key, index]));
    const fallbackIndex = fallback === undefined ? -1 : results.push(fallback) - 1;
    const noneIndex = none === undefined ? fallbackIndex : results.push(none) - 1;
    return {
      tested: [from],
      results,
      select: ([from]) => {
        const value = caseValue(from);
        if (value === null) {
          return noneIndex;
        }
        for (const key of caseKeys(value)) {
          const index = indexes.get(key);
          if (index !== undefined) {
            return index;
          }
        }
        return fallbackIndex;
      },
    };
  }
  const { from: shared, branches, else: fallback } = input.when;
  const tested: Expression[] = shared === undefined ? [] : [shared];
  const tests: { source: number; is: ExprCaseCondition }[] = branches.map((branch, index) => {
    if (branch.from !== undefined) {
      tested.push(branch.from);
      return { source: tested.length - 1, is: branch.is };
    }
    if (shared === undefined) {
      throw new ExprCaseBranchFromError(index);
    }
    return { source: 0, is: branch.is };
  });
  const results = branches.map((branch) => branch.then);
  const elseIndex = fallback === undefined ? -1 : results.push(fallback) - 1;
  return {
    tested,
    results,
    select: (values) => {
      const index = tests.findIndex(({ source, is }) => caseConditionHolds(is, values[source]));
      return index === -1 ? elseIndex : index;
    },
  };
}

export default CaseExpression;
