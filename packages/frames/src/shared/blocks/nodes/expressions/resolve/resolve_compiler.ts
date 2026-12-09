import { BehaviorSubject, type Observable } from 'rxjs';
import type { ExprResolveInput } from '@noemata/frames-schema/blocks/nodes/expressions/resolve/resolve_schema.ts';
import { ExpressionError, ExpressionPathError } from '../../../runtime/engine_errors.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlotList } from '../../../runtime/expressions/expression_slot_list.ts';
import { constantSource } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import {
  collectEmbeddedExpressions,
  type CollectedExpression,
  type Reconstruct,
} from './walk_embedded_expressions.ts';

/** A no-op reconstruction used before the first input. */
const reconstructNothing: Reconstruct = () => undefined;

/**
 * `@expr/resolve`: the input with every embedded `@expr/*` expression
 * replaced by its latest value.
 *
 * Each embedded expression is evaluated in its own position of an
 * {@link ExpressionSlotList}, so a changed expression replaces only its
 * position. An error of an embedded expression is wrapped in an
 * {@link ExpressionPathError} that names its structural path.
 */
class ResolveExpression extends ExpressionInstance<ExprResolveInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly expressions: ExpressionSlotList<unknown>;
  private readonly stages: Stages;
  /** Signals that the input changed while the embedded expression slots stayed the same. */
  private readonly rebuilt$ = new BehaviorSubject<void>(undefined);
  private reconstruct: Reconstruct = reconstructNothing;
  private input: ExprResolveInput | undefined = undefined;
  private hasInput = false;
  /** The path of each embedded expression, by position. */
  private paths: readonly string[] = [];

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.expressions = new ExpressionSlotList<unknown>(env);
    this.stages = new Stages(env);
  }

  next(input: ExprResolveInput): void {
    if (this.hasInput && input === this.input) {
      return;
    }
    const collected: CollectedExpression[] = [];
    const reconstruct = collectEmbeddedExpressions(input, '', collected);
    const paths = collected.map(({ path }) => path || '$root');
    let changed: boolean;
    try {
      changed = this.expressions.set(collected.map(({ expression }) => expression));
    } catch (error) {
      throw atPath(collected, paths, error);
    }
    this.paths = paths;
    this.reconstruct = reconstruct;
    if (changed || !this.hasInput) {
      this.output$.next(this.combine(this.expressions.outputs$));
    } else {
      this.rebuilt$.next();
    }
    this.input = input;
    this.hasInput = true;
  }

  dispose(): void {
    this.expressions.dispose();
    this.rebuilt$.complete();
    this.stages.dispose();
    this.output$.complete();
  }

  private combine(outputs: readonly Observable<unknown>[]): Observable<unknown> {
    const stages = this.stages;
    const values$: Observable<unknown[]> =
      outputs.length === 0
        ? constantSource([])
        : stages.map(
            outputs.map((output$, index) =>
              stages.map([output$], (value) => value, {
                catchError: (cause: unknown) => {
                  throw new ExpressionPathError(this.paths[index], { cause });
                },
              }),
            ),
            (...values) => values,
          );
    return stages.map([this.rebuilt$, values$], (_rebuilt, values) => this.reconstruct(values), {
      share: 'replay',
    });
  }
}

/**
 * `error` labelled with the path of the embedded expression it is attributed
 * to, or `error` itself when it names none of them.
 */
function atPath(collected: CollectedExpression[], paths: string[], error: unknown): unknown {
  if (!ExpressionError.is(error)) {
    return error;
  }
  const index = collected.findIndex(({ expression }) => expression === error.expression);
  return index === -1 ? error : new ExpressionPathError(paths[index], { cause: error });
}

export default ResolveExpression;
