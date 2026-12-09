import {
  catchError,
  combineLatest,
  defer,
  EMPTY,
  finalize,
  from,
  of,
  switchMap,
  throwError,
  type Observable,
} from 'rxjs';
import { isAbortError, withAbort } from '@noemata/std/abort.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { ExprAutocompleteInput } from '@noemata/frames-schema/blocks/nodes/expressions/autocomplete/autocomplete_schema.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { TimerangeContext } from '../../../runtime/timerange_context.ts';
import type { AutocompleteItem } from './autocomplete_item.ts';

/**
 * `@expr/autocomplete`.
 *
 * Resolves the `field`, optional `value`, and optional `table` props in their
 * slots, reads `FrameRuntime` and `TimerangeContext` from the instance's
 * context, then calls the appropriate autocomplete database method:
 *
 * - **No value**: `frameRuntime.engine.metadata(frameRuntime.frame.view).columns({ field })` — suggests
 *   column names matching the field prefix.
 * - **With value**: `frameRuntime.engine.metadata(frameRuntime.frame.view).values({ field, value })` —
 *   suggests values for the column matching the prefix.
 *
 * Changing any resolved input aborts the current request. The timerange is
 * `undefined` when the context has no `TimerangeContext`.
 */
class AutocompleteExpression extends ExpressionInstance<ExprAutocompleteInput, AutocompleteItem[]> {
  readonly output$ = new SwitchedOutput<AutocompleteItem[]>(this.env.owner);
  private readonly field: ExpressionSlot<string>;
  private readonly value: ExpressionSlot<string | undefined>;
  private readonly table: ExpressionSlot<string | undefined>;
  private input: ExprAutocompleteInput | null = null;
  /** Whether the context has `TimerangeContext`, which determines the output source. */
  private hasTimerange: boolean | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.field = new ExpressionSlot<string>(env);
    this.value = new ExpressionSlot<string | undefined>(env);
    this.table = new ExpressionSlot<string | undefined>(env);
  }

  next(input: ExprAutocompleteInput): void {
    if (input === this.input) {
      return;
    }
    const context = this.env.context;
    const hasTimerange = context.has(TimerangeContext);
    if (hasTimerange !== this.hasTimerange) {
      const timerange$: Observable<Timerange | undefined> = hasTimerange
        ? defer(() => context.value$(TimerangeContext))
        : of(undefined);
      this.output$.next(
        combineLatest([
          context.value$(FrameRuntimeContext),
          this.field.output$,
          this.value.output$,
          this.table.output$,
          timerange$,
        ]).pipe(
          switchMap(([frameRuntime, field, value, table, timerange]) =>
            request$(frameRuntime, field, value, table, timerange),
          ),
        ),
      );
    }
    this.field.set(input.field);
    this.value.set(input.value);
    this.table.set(input.table);
    this.input = input;
    this.hasTimerange = hasTimerange;
  }

  dispose(): void {
    this.field.dispose();
    this.value.dispose();
    this.table.dispose();
    this.output$.complete();
  }
}

/** Requests suggestions for one input combination and aborts the request on unsubscribe. */
function request$(
  frameRuntime: FrameRuntime,
  field: string,
  value: string | undefined,
  table: string | undefined,
  timerange: Timerange | undefined,
): Observable<AutocompleteItem[]> {
  const tables = table ? [table] : undefined;
  const controller = new AbortController();

  let promise: Promise<AutocompleteItem[]>;

  if (value !== undefined) {
    promise = frameRuntime.engine
      .metadata(frameRuntime.frame.view)
      .values({
        field,
        value,
        ...(tables ? { tables } : {}),
        timerange,
        signal: controller.signal,
      })
      .then((rows) => rows.map((row) => ({ value: row.value, title: row.value })));
  } else {
    promise = frameRuntime.engine
      .metadata(frameRuntime.frame.view)
      .columns({
        field,
        ...(tables ? { tables } : {}),
        signal: controller.signal,
      })
      .then((rows) => rows.map((row) => ({ value: row.name, title: row.name })));
  }

  return from(withAbort(promise, controller.signal)).pipe(
    catchError((err) => (isAbortError(err) ? EMPTY : throwError(() => err))),
    finalize(() => controller.abort()),
  );
}

export default AutocompleteExpression;
