import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type {
  ExprPairedQueryInput,
  PairedQueryBackground,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { PairedQueryRun } from './paired_query_runs.ts';

/** Plans the sub-queries of a paired query and creates the query node of each step. */
type PlanPairedQueryRuns = (
  input: ExprPairedQueryInput,
  background: PairedQueryBackground | undefined,
  hasComparison: boolean,
) => PairedQueryRun[];

/**
 * The definition of an authored `@expr/paired_query`. A document builds one
 * for each such fragment when it parses; the constructor only stores the
 * input. The node keeps the runs planned without a background and the runs
 * planned with the input's own background, with and without a comparison
 * window. The reader passes the function that plans them, so this module
 * imports no planning code.
 */
export class PairedQueryDefinitionNode extends QueryObjectNode<
  'paired_query_definition',
  ExprPairedQueryInput
> {
  #foreground: PairedQueryRun[] | undefined;
  #background: PairedQueryRun[] | undefined;
  #comparedBackground: PairedQueryRun[] | undefined;

  constructor(input: ExprPairedQueryInput) {
    super('paired_query_definition', input);
  }

  /** Passes the kept runs to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.#foreground);
    mark.value(this.#background);
    mark.value(this.#comparedBackground);
  }

  /**
   * The runs for the resolved `background`, which `plan` returns. A background
   * resolved from an expression is planned on each call.
   *
   * These are three kept values, each of one entry without a key: the runs
   * without a background, and the runs with the input's own background with
   * and without a comparison window. Each depends on the input alone, and
   * the definition node owns them.
   */
  runs(
    background: PairedQueryBackground | undefined,
    hasComparison: boolean,
    plan: PlanPairedQueryRuns,
  ): PairedQueryRun[] {
    const input = this.body;
    if (background === undefined) {
      this.recordCall('runs', this.#foreground !== undefined);
      return (this.#foreground ??= plan(input, undefined, false));
    }
    if (background !== input.background) {
      this.recordCall('runs');
      return plan(input, background, hasComparison);
    }
    if (hasComparison) {
      this.recordCall('runs', this.#comparedBackground !== undefined);
      return (this.#comparedBackground ??= plan(input, background, true));
    }
    this.recordCall('runs', this.#background !== undefined);
    return (this.#background ??= plan(input, background, false));
  }
}
