import {
  BehaviorSubject,
  combineLatest,
  defer,
  EMPTY,
  first,
  from,
  last,
  map,
  mergeMap,
  Observable,
  of,
  scan,
  switchMap,
} from 'rxjs';
import { float64, timestamp, TimeUnit, utf8 } from '@uwdata/flechette';
import { isPromise } from '@noemata/std/is_promise.ts';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExprCommandInput } from '@noemata/frames-schema/blocks/nodes/expressions/command/command_schema.ts';
import {
  EXPR_COMMAND_SPECS,
  type ExprCommandKey,
} from '@noemata/frames-schema/blocks/nodes/expressions/command/command_specs.ts';
import type { CommandFormat } from '@noemata/commands/command_results.ts';
import { Table } from '@noemata/table/table.ts';
import type { CommandRunEvent, CommandRunner } from '../../../../commands/command_runner.ts';
import { TriggerContext } from '../../../../effects/trigger_context.ts';
import { optionalContextValue$ } from '../../../runtime/context/optional_context_value.ts';
import { FrameResolverContext } from '../../../runtime/db_runtime_context.ts';
import type { ExecutionTracker } from '../../../runtime/expressions/execution_tracker.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { ExpressionSlotRecord } from '../../../runtime/expressions/expression_slot_record.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { shallowEqual } from '../../../util/shallow_equal.ts';
import {
  CommandFailedError,
  CommandProgressBindingError,
  CommandRunnerUnavailableError,
} from './command_errors.ts';
import { commandArgumentValue } from './command_argument_value.ts';
import { progressFraction, recordProgress } from './command_progress_table.ts';

/** One row in the command run table. */
interface CommandEventRow {
  Time: Date;
  Kind: 'log' | 'progress' | 'outcome';
  Message: string;
  /** Latest progress fraction, from `0` before progress to `1` at the outcome. */
  Progress: number;
}

const EVENT_COLUMN_TYPES = {
  Time: timestamp(TimeUnit.MILLISECOND),
  Kind: utf8(),
  Message: utf8(),
  Progress: float64(),
};

/** Builds a typed run-event table, including when `rows` is empty. */
export function commandEventsTable(rows: readonly CommandEventRow[]): Table {
  return Table.fromArrays(
    {
      Time: rows.map((row) => row.Time),
      Kind: rows.map((row) => row.Kind),
      Message: rows.map((row) => row.Message),
      Progress: rows.map((row) => row.Progress),
    },
    { types: EVENT_COLUMN_TYPES },
  );
}

/**
 * Converts a run event to a row, leaving missing progress for the caller to
 * fill. Progress start and stop messages become `log` rows. A failed outcome
 * throws {@link CommandFailedError} and ends the table.
 */
function eventRow(
  event: CommandRunEvent,
  now: () => Date,
): Omit<CommandEventRow, 'Progress'> & { Progress: number | null } {
  const Time = now();
  if ('log' in event) {
    return { Time, Kind: 'log', Message: event.log, Progress: null };
  }
  if ('progress' in event || 'progress_done' in event) {
    const { message } = 'progress' in event ? event.progress : event.progress_done;
    return { Time, Kind: 'log', Message: message, Progress: null };
  }
  if ('progress_update' in event) {
    const { current, total } = event.progress_update;
    return {
      Time,
      Kind: 'progress',
      Message: total === null ? `${current}` : `${current}/${total}`,
      Progress: progressFraction(current, total),
    };
  }
  if ('outcome' in event) {
    return {
      Time,
      Kind: 'outcome',
      Message: event.outcome === undefined ? 'Completed' : JSON.stringify(event.outcome),
      Progress: 1,
    };
  }
  throw new CommandFailedError(event.failed.message);
}

/**
 * Runs `command` once in `format` with the first resolved `args` and emits its
 * run events. Writes progress indicator rows to `progress` when it is set.
 */
function runEvents$(
  runner: CommandRunner,
  command: string,
  args$: Observable<Record<string, unknown>>,
  format: CommandFormat,
  progress: BehaviorSubject<unknown> | null,
  now: () => Date = () => new Date(),
): Observable<CommandRunEvent> {
  return args$.pipe(
    first(),
    switchMap((args) => runner.run(command, args, format).pipe(recordProgress(progress, now))),
  );
}

/**
 * Runs `command` once with the first resolved `args` and emits a growing table
 * of events. A failed outcome or a runner error errors the table. Each row
 * carries the latest progress fraction, starting at `0` and reaching `1` for an
 * outcome. Writes progress indicator rows to `progress` when it is set.
 */
export function runCommandTable$(
  runner: CommandRunner,
  command: string,
  args$: Observable<Record<string, unknown>>,
  progress: BehaviorSubject<unknown> | null,
  now: () => Date = () => new Date(),
): Observable<Table> {
  return runEvents$(runner, command, args$, 'json', progress, now).pipe(
    map((event) => eventRow(event, now)),
    scan(
      (rows: CommandEventRow[], row) => [
        ...rows,
        { ...row, Progress: row.Progress ?? rows.at(-1)?.Progress ?? 0 },
      ],
      [],
    ),
    map(commandEventsTable),
  );
}

/**
 * Runs `command` once with the first resolved `args` and emits the Arrow table
 * of its outcome. A failed outcome or runner error errors the table. Writes
 * progress indicator rows to `progress` when it is set.
 */
function runCommandResult$(
  runner: CommandRunner,
  command: string,
  args$: Observable<Record<string, unknown>>,
  progress: BehaviorSubject<unknown> | null,
): Observable<Table> {
  return runEvents$(runner, command, args$, 'arrow', progress).pipe(
    mergeMap((event) => {
      if ('failed' in event) {
        throw new CommandFailedError(event.failed.message);
      }
      if (!('outcome' in event)) {
        return EMPTY;
      }
      if (!(event.outcome instanceof Table)) {
        throw new TypeError(`"${command}" returned an Arrow result that is not a table`);
      }
      return of(event.outcome);
    }),
  );
}

const NO_ARGS: Record<string, unknown> = {};

/**
 * Keeps the host active until the run completes, errors, or is unsubscribed.
 * This lets a headless render receive the run outcome after rendering its
 * first event table.
 */
function trackRun(executions: ExecutionTracker, source$: Observable<Table>): Observable<Table> {
  return new Observable<Table>((subscriber) => {
    const end = executions.begin({ blocking: false });
    const subscription = source$.subscribe({
      next: (table) => subscriber.next(table),
      error: (error: unknown) => {
        end();
        subscriber.error(error);
      },
      complete: () => {
        end();
        subscriber.complete();
      },
    });
    return () => {
      end();
      subscription.unsubscribe();
    };
  });
}

/**
 * `@expr/command` runs the command named by the input's single key. The
 * command receives the first resolved values of its options other than
 * `progress`. Table options are passed as row objects, with bigint cells
 * converted to numbers (see {@link commandArgumentValue}).
 * The output is the command's Arrow table when its spec declares one, or a
 * table of run events otherwise. Progress indicator rows are written to the
 * `progress` binding.
 *
 * In a workflow step, the command runs on the trigger's command service, and
 * the run-event table is emitted once the command finishes: a step keeps the
 * first value it receives. Elsewhere it runs on the frame resolver's command
 * runner, and the table grows with each event.
 *
 * The output errors with {@link CommandRunnerUnavailableError} if the host
 * has no command runner, and with {@link CommandProgressBindingError}
 * if `progress` does not resolve to a writable binding. A changed command or
 * option value starts a new run.
 */
class CommandExpression extends ExpressionInstance<ExprCommandInput, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  /** The options other than `progress`, one slot per key. */
  private readonly values: ExpressionSlotRecord<unknown>;
  private readonly progress: ExpressionSlot<unknown>;
  private input: ExprCommandInput | null = null;
  private command: ExprCommandKey | null = null;
  private args: Record<string, unknown> = NO_ARGS;
  private args$: Observable<Record<string, unknown>> = of(NO_ARGS);

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.values = new ExpressionSlotRecord<unknown>(env);
    this.progress = new ExpressionSlot<unknown>(env);
  }

  next(input: ExprCommandInput): void {
    if (input === this.input) {
      return;
    }
    // The schema admits exactly one key, the command's key.
    const [command, args] = Object.entries(input)[0] as [ExprCommandKey, Record<string, unknown>];
    if (command === this.command && shallowEqual(args, this.args)) {
      this.input = input;
      return;
    }
    const context = this.env.context;
    const runner$ = optionalContextValue$(TriggerContext, context).pipe(
      switchMap((trigger) =>
        trigger === undefined
          ? context
              .value$(FrameResolverContext)
              .pipe(map(({ commands }) => ({ commands, settled: false })))
          : of({ commands: trigger.commands, settled: true }),
      ),
    );
    const { progress, ...values } = args;
    if (this.values.set(values)) {
      this.args$ = valuesArgs$(this.values.outputs$);
    }
    const args$ = this.args$;
    const executions = this.env.executions;
    const spec = EXPR_COMMAND_SPECS[command];
    this.output$.next(
      runner$.pipe(
        switchMap(({ commands, settled }) => {
          if (commands === null) {
            throw new CommandRunnerUnavailableError(command);
          }
          return this.progressBinding$(command, progress).pipe(
            switchMap((binding) =>
              trackRun(
                executions,
                spec.arrow === true
                  ? runCommandResult$(commands, command, args$, binding)
                  : settled
                    ? runCommandTable$(commands, command, args$, binding).pipe(last())
                    : runCommandTable$(commands, command, args$, binding),
              ),
            ),
          );
        }),
      ),
    );
    this.input = input;
    this.command = command;
    this.args = args;
  }

  dispose(): void {
    this.values.dispose();
    this.progress.dispose();
    this.output$.complete();
  }

  /**
   * The writable binding resolved by `value`, or `null` when `value` is
   * `undefined`. If the expression type is still loading, the binding is
   * resolved after the type loads.
   */
  private progressBinding$(
    command: ExprCommandKey,
    value: unknown,
  ): Observable<BehaviorSubject<unknown> | null> {
    if (value === undefined) {
      return of(null);
    }
    const entry = isExpression(value) ? this.env.registry.get(parseExpression(value).type) : null;
    const bind = (): BehaviorSubject<unknown> => {
      this.progress.set(value);
      const binding = this.progress.current$;
      if (!(binding instanceof BehaviorSubject)) {
        throw new CommandProgressBindingError(command);
      }
      return binding;
    };
    return isPromise(entry) ? from(entry).pipe(map(bind)) : defer(() => of(bind()));
  }
}

/**
 * Resolves command options from `outputs`, omitting options that resolve to
 * `undefined`.
 */
function valuesArgs$(
  outputs: Readonly<Record<string, Observable<unknown>>>,
): Observable<Record<string, unknown>> {
  const keys = Object.keys(outputs);
  if (keys.length === 0) {
    return of(NO_ARGS);
  }
  return combineLatest(keys.map((key) => outputs[key])).pipe(
    map((resolved) =>
      Object.fromEntries(
        keys.flatMap((key, index) =>
          resolved[index] === undefined
            ? []
            : [[key, commandArgumentValue(resolved[index])] as const],
        ),
      ),
    ),
  );
}

export default CommandExpression;
