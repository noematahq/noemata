import type { Observable } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExprStructQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/struct_query/struct_query_schema.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';

/** The kinds whose output is the resolved body without its kind key. */
const UNTAGGED_KINDS: ReadonlySet<string> = new Set(['expression', 'select', 'sort']);

/**
 * `@expr/struct/query`: the query part its input describes, with embedded
 * expressions replaced by their resolved values.
 *
 * The input is resolved as one value, so a new kind and its body reach
 * subscribers together. `expression`, `select`, and `sort` emit their body;
 * the other kinds emit `{ [kind]: body }`.
 */
class StructQueryExpression extends ExpressionInstance<ExprStructQueryInput, unknown> {
  readonly output$: Observable<unknown>;
  private readonly resolved: ExpressionSlot<ExprStructQueryInput>;
  private readonly stages: Stages;
  private input: ExprStructQueryInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.resolved = new ExpressionSlot<ExprStructQueryInput>(env);
    this.stages = new Stages(env);
    this.output$ = this.stages.map([this.resolved.output$], queryPart, { share: 'replay' });
  }

  next(input: ExprStructQueryInput): void {
    if (input === this.input) {
      return;
    }
    this.resolved.set(expr('@expr/resolve', input));
    this.input = input;
  }

  dispose(): void {
    this.resolved.dispose();
    this.stages.dispose();
  }
}

/** The query part of a resolved `@expr/struct/query` input. */
function queryPart(input: ExprStructQueryInput): unknown {
  const { type, value } = fromExternalVariant(input);
  return UNTAGGED_KINDS.has(type) ? value : input;
}

export default StructQueryExpression;
