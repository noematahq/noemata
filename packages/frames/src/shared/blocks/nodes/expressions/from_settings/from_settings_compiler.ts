import { map, ReplaySubject } from 'rxjs';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { ExprFromSettingsInput } from '@noemata/frames-schema/blocks/nodes/expressions/from_settings/from_settings_schema.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  DeploymentSettingsContext,
  FrameRuntimeContext,
} from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { deferSource, type SourceStream } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { shallowEqual } from '../../../util/shallow_equal.ts';
import { ExprFromSettingsUnavailableError } from './from_settings_errors.ts';
import { settingsTable } from './settings_table.ts';

/**
 * Returns the context's deployment settings as a table. Throws
 * {@link ExprFromSettingsUnavailableError} when the context has no settings
 * or the revision has no settings file.
 */
class FromSettingsExpression extends ExpressionInstance<ExprFromSettingsInput, Table> {
  readonly output$: SourceStream<Table>;
  private readonly keys$ = new ReplaySubject<readonly string[] | undefined>(1);
  private readonly stages: Stages;
  private input: ExprFromSettingsInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.stages = new Stages(env);
    // A render or workflow run carries the settings on its route invocation's view;
    // a resource evaluation, which has no frame runtime, sets them directly.
    const settings$ = deferSource(() => {
      const { context } = env;
      if (context.has(FrameRuntimeContext)) {
        return context
          .value$(FrameRuntimeContext)
          .pipe(map((runtime) => runtime.frame.view.invocation.parameterized.settings));
      }
      if (context.has(DeploymentSettingsContext)) {
        return context.value$(DeploymentSettingsContext);
      }
      throw new ExprFromSettingsUnavailableError('this context has no deployment settings.');
    });
    this.output$ = this.stages.map(
      [this.keys$, settings$],
      (keys, settings: DeploymentSettings | null) => {
        if (settings === null) {
          throw new ExprFromSettingsUnavailableError(
            'the revision has no settings file; publish it with `noemata publish`.',
          );
        }
        return settingsTable(settings, keys);
      },
      { share: 'replay' },
    );
  }

  next(input: ExprFromSettingsInput): void {
    if (input === this.input) {
      return;
    }
    const keys = input.filter?.keys;
    if (this.input === null || !shallowEqual(this.input.filter?.keys, keys)) {
      this.keys$.next(keys);
    }
    this.input = input;
  }

  dispose(): void {
    this.keys$.complete();
    this.stages.dispose();
  }
}

export default FromSettingsExpression;
