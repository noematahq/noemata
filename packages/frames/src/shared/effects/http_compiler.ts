import { combineLatest, first, map, of, switchMap, type Observable } from 'rxjs';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { Table } from '@noemata/table/table.ts';
import type { EffectInput } from '@noemata/frames-schema/effects/effect_input.ts';
import type { HTTPRequest } from '@noemata/frames-schema/effects/http_schema.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlotList } from '../blocks/runtime/expressions/expression_slot_list.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { KeyedSlots } from '../blocks/util/keyed_slots.ts';
import { runAbortable } from '../blocks/util/run_abortable.ts';
import { expectTable } from '../values/lift.ts';
import { type HTTPAuthentication } from './http_authentication.ts';
import { effectSourceExpression } from './effect_source_expression.ts';
import { triggerContextValue$ } from './trigger_context_value.ts';
import { prepareHTTPRequest } from './http_request.ts';

/** Execute one request from a snapshot of the input and props, only with a host network grant. */
class HTTPExpression extends ExpressionInstance<EffectInput<HTTPRequest>, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  /** The source, URL, body, and authentication values, one slot each. */
  private readonly values: KeyedSlots;
  private readonly headers: ExpressionSlotList;
  private input: EffectInput<HTTPRequest> | null = null;
  /**
   * The request of the current input. Failures are retained as well as
   * successes: resubscription must not retry a possibly accepted request.
   */
  private execution: Promise<Table> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.values = new KeyedSlots(env);
    this.headers = new ExpressionSlotList(env);
  }

  next(input: EffectInput<HTTPRequest>): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    this.execution = null;
    const { from, props } = normalizeOperableExpressionInput(input);
    this.output$.next(
      triggerContextValue$('@expr/http', this.env.context).pipe(
        first(),
        switchMap((trigger) => {
          trigger.signal.throwIfAborted();
          const headers$ = this.headers$(props.headers);
          const authentication$ = this.authentication$(props.authentication);
          return combineLatest([
            this.values.evaluate('from', effectSourceExpression(from)),
            this.values.evaluate<string>('url', asExpression(props.url)),
            headers$,
            this.values.evaluate('body', asExpression(requestBody(props.body))),
            authentication$,
          ]).pipe(
            first(),
            switchMap(([source, url, headers, bodyValue, authentication]) => {
              expectTable(source);
              const request = prepareHTTPRequest(props, url, headers, bodyValue);
              return runAbortable(
                (signal) =>
                  (this.execution ??= trigger.http(
                    { request, authentication, timeoutMs: props.timeout_ms ?? 30_000 },
                    trigger,
                    AbortSignal.any([signal, trigger.signal]),
                  )),
              );
            }),
          );
        }),
        abortableShareReplay(),
      ),
    );
  }

  dispose(): void {
    this.values.dispose();
    this.headers.dispose();
    this.output$.complete();
  }

  private headers$(headers: HTTPRequest['headers']): Observable<unknown[]> {
    const values = Object.values(headers ?? {}).map((value) => asExpression(value));
    this.headers.set(values);
    return values.length > 0 ? combineLatest(this.headers.outputs$) : EMPTY_HEADERS;
  }

  private authentication$(
    auth: HTTPRequest['authentication'],
  ): Observable<HTTPAuthentication | null> {
    if (!auth) {
      return NO_AUTHENTICATION;
    }
    if ('bearer' in auth) {
      return this.values
        .evaluate('bearer', auth.bearer)
        .pipe(map((bearer): HTTPAuthentication => ({ bearer })));
    }
    return combineLatest([
      this.values.evaluate('username', asExpression(auth.basic.username)),
      this.values.evaluate('password', auth.basic.password),
    ]).pipe(map(([username, password]): HTTPAuthentication => ({ basic: { username, password } })));
  }
}

const EMPTY_HEADERS: Observable<unknown[]> = of([]);
const NO_AUTHENTICATION: Observable<null> = of(null);

/** The authored body value of whichever body form `body` uses, or `null` without a body. */
function requestBody(body: HTTPRequest['body']): unknown {
  return body ? ('json' in body ? body.json : 'text' in body ? body.text : body.form) : null;
}

export { HTTPExpression as httpCompiler };
