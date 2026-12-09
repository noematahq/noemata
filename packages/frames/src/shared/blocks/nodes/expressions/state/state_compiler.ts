import { BehaviorSubject } from 'rxjs';
import { createValidatorFromJSONSchema } from '@noemata/tinyschema';
import type { ExprStateInput } from '@noemata/frames-schema/blocks/nodes/expressions/state/state_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { AuthoredDefaults } from '../../../runtime/state/authored_defaults.ts';

/**
 * `@expr/state`: a writable `BehaviorSubject` seeded with its default.
 * `output$` is that subject for the life of the instance; callers write
 * through it, for example with `context.setBindingValue()`.
 *
 * The subject is seeded from the first value of `defaults`. New input with the
 * same authored `defaults` and `schema` JSON keeps the current value. Changed
 * `defaults` or `schema` reseeds the subject from the first value of the new
 * `defaults`. An optional `schema` validates the default; an invalid default
 * leaves the binding empty.
 *
 * `next` throws a `BlockSuspendSignal` while `defaults` has no value. Its
 * promise settles when `defaults` emits or fails, allowing `next` to retry
 * with the same input. A synchronous default never suspends. Disposal leaves
 * the subject open.
 */
class StateExpression extends ExpressionInstance<ExprStateInput, unknown> {
  readonly output$ = new BehaviorSubject<unknown>(undefined);
  private readonly defaults: AuthoredDefaults;
  private input: ExprStateInput | null = null;
  private seeded = false;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.defaults = new AuthoredDefaults(env);
  }

  next(input: ExprStateInput): void {
    if (input === this.input) {
      return;
    }
    const definition =
      typeof input === 'object'
        ? { defaults: input.defaults, schema: input.schema }
        : { defaults: input, schema: undefined };
    if (this.defaults.set(definition.defaults, definition)) {
      this.seeded = false;
    }
    const defaults = this.defaults.read();
    if (!this.seeded) {
      const dropped =
        defaults !== undefined &&
        definition.schema &&
        !createValidatorFromJSONSchema(definition.schema).validate(defaults).valid;
      this.output$.next(dropped ? undefined : defaults);
      this.seeded = true;
    }
    this.input = input;
  }

  dispose(): void {
    this.defaults.dispose();
  }
}

export default StateExpression;
