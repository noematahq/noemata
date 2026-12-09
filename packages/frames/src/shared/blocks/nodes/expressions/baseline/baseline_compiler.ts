import isPlainObject from 'lodash-es/isPlainObject.js';
import { map, type Observable } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  BaselineModel,
  ExprBaselineInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/baseline/baseline_schema.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { resolvedNumberOption, SeriesSource } from '../series_source.ts';
import { baseline, type BaselineOptions } from './baseline.ts';

const EXPRESSION = '@expr/baseline';

/** `@expr/baseline`: the source table with the expected band of its value series appended. */
class BaselineExpression extends ExpressionInstance<ExprBaselineInput, Table> {
  readonly output$: Observable<Table>;
  private readonly series: SeriesSource;
  private input: ExprBaselineInput | null = null;
  /** The output names of the appended columns, read for each source emission. */
  private as: BaselineOptions['as'] = undefined;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.series = new SeriesSource(env, EXPRESSION);
    // A changed `as` comes with changed props, which re-emit the source.
    this.output$ = this.series.output$.pipe(
      map(({ table, value, along, by, options }) =>
        baseline(table, {
          value,
          along,
          by,
          as: this.as,
          model: resolvedModel(options.model),
          band: resolvedNumberOption(options.band, 'band', EXPRESSION),
        }),
      ),
      abortableShareReplay(),
    );
  }

  next(input: ExprBaselineInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    this.as = props.as;
    this.series.set(from, props);
    this.input = input;
  }

  dispose(): void {
    this.series.dispose();
  }
}

const MODEL_TAGS = ['cycle', 'trend', 'level'] as const;

function resolvedModel(value: unknown): BaselineModel | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value as object);
    if (keys.length === 1 && (MODEL_TAGS as readonly string[]).includes(keys[0])) {
      return value as BaselineModel;
    }
  }
  throw new Error(
    `${EXPRESSION}: \`model\` must resolve to one of ` +
      MODEL_TAGS.map((tag) => `{ "${tag}": … }`).join(', '),
  );
}

export default BaselineExpression;
