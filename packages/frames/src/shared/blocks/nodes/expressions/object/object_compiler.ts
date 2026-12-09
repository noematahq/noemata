import type { ExprObjectInput } from '@noemata/frames-schema/blocks/nodes/expressions/object/object_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import type { SourceStream } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';

/** `@expr/object`: the single-property object a key and value pair describes. */
class ObjectExpression extends ExpressionInstance<ExprObjectInput, Record<string, unknown>> {
  readonly output$: SourceStream<Record<string, unknown>>;
  private readonly key: ExpressionSlot<unknown>;
  private readonly value: ExpressionSlot<unknown>;
  private readonly stages: Stages;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.key = new ExpressionSlot<unknown>(env);
    this.value = new ExpressionSlot<unknown>(env);
    this.stages = new Stages(env);
    this.output$ = this.stages.map(
      [this.key, this.value],
      (key, value) => ({ [String(key)]: value }),
      { share: 'replay' },
    );
  }

  next(input: ExprObjectInput): void {
    this.key.set(input.key);
    this.value.set(input.value);
  }

  dispose(): void {
    this.key.dispose();
    this.value.dispose();
    this.stages.dispose();
  }
}

export default ObjectExpression;
