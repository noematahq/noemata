import { combineLatest, distinctUntilChanged, map, of, switchMap, type Observable } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  normalizeConnectInput,
  type ConnectorCall,
  type ExprConnectInput,
} from '@noemata/frames-schema/effects/connect_schema.ts';
import type { ResolvedConnectorEntry } from '../connectors/connector_entry.ts';
import {
  TemplateRegistry,
  TemplateRegistryContext,
  TEMPLATE_REGISTRY_KEY,
} from '../templates/template_registry.ts';
import { ContextKeyNotFoundError } from '../blocks/runtime/context/context_errors.ts';
import { optionalContextValue$ } from '../blocks/runtime/context/optional_context_value.ts';
import type { ReadableContext } from '../blocks/runtime/context/readable_context.ts';
import { ScopeOverlay } from '../blocks/runtime/context/scope_overlay.ts';
import { asExpression } from '../blocks/nodes/expressible.ts';
import { applyOperator } from '../blocks/nodes/expressions/apply_operator.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../blocks/runtime/expressions/expression_slot.ts';
import { ExpressionSlotRecord } from '../blocks/runtime/expressions/expression_slot_record.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import {
  ConnectorReferenceError,
  DISABLED_CONNECTOR_REASON,
} from '../connectors/connectors_file_errors.ts';
import {
  bindReferenceParameters,
  bindTemplateParameters,
  prepareEntryTemplateParameters,
  type PreparedTemplateParameters,
} from '../templates/resolve_template_parameters.ts';
import { TemplateParameterError } from '../templates/template_parameter_error.ts';
import { invocable } from '../templates/invocable.ts';
import { triggerContextValue$ } from './trigger_context_value.ts';

/**
 * Evaluates `@expr/connect` against a connector pinned with the workflow.
 * Resolves configuration templates in the connectors file and call input
 * templates in the caller's file, then binds validated values for `execute`.
 * The values are validated with the schemas that the connector's nodes keep
 * prepared: the parameter schema on the `partial` template node and the
 * `input` schema on the body's definition node, so the runs of every workflow
 * that pins the connector share one compiled validator for each.
 * When `from` is supplied, evaluates `execute` as an operator. Registered in
 * trigger hosts through `registerEffectCompilers`.
 */
class ConnectExpression extends ExpressionInstance<ExprConnectInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  /** The configuration values, in the connectors file's scope; `null` until a connector resolves. */
  private configuration: ExpressionSlotRecord | null = null;
  private readonly invocation: ExpressionSlotRecord;
  private readonly body: ExpressionSlot;
  private input: ExprConnectInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.invocation = new ExpressionSlotRecord(env);
    this.body = new ExpressionSlot(env);
  }

  next(input: ExprConnectInput): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    const { from, call } = normalizeConnectInput(input);
    const context = this.env.context;
    this.output$.next(
      triggerContextValue$('@expr/connect', context).pipe(
        switchMap((trigger) => {
          const entry = trigger.connectors.get(call.ref);
          if (entry === undefined) {
            throw new ConnectorReferenceError(call.ref, 'is not pinned with this workflow.');
          }
          if (!entry.connector.enabled) {
            throw new ConnectorReferenceError(call.ref, DISABLED_CONNECTOR_REASON);
          }
          return templateRegistry$(context).pipe(
            switchMap((registry) => this.bind(registry, entry, from, call)),
          );
        }),
        switchMap((node) => {
          this.body.set(node);
          return this.body.output$;
        }),
        abortableShareReplay(),
      ),
    );
  }

  dispose(): void {
    this.configuration?.dispose();
    this.invocation.dispose();
    this.body.dispose();
    this.output$.complete();
  }

  /** The connector body bound to the resolved configuration and invocation values. */
  private bind(
    registry: TemplateRegistry,
    entry: ResolvedConnectorEntry,
    from: Expression | null,
    call: ConnectorCall,
  ): Observable<Expression> {
    const { connector } = entry;
    const bodyRegistry = registry.forFile(connector.source_path);
    if (!invocable(connector.execute, from !== null)) {
      throw new TemplateParameterError(
        `Connector "${call.ref}" cannot be invoked as ${from === null ? 'an expression' : 'an operator'}.`,
      );
    }
    const body = connector.execute as Expression;
    this.configuration?.dispose();
    this.configuration = new ExpressionSlotRecord(
      this.env.withContext(
        new ScopeOverlay(
          this.env.context,
          new Map([[TemplateRegistryContext, of(registry.forFile(connector.path))]]),
        ),
      ),
    );
    return combineLatest([
      values$(this.configuration, connector.params),
      values$(this.invocation, call.params ?? {}),
    ]).pipe(
      map(([configuration, invocation]) => {
        const resolved = {
          ...bindConnectorValues(configurationParameters(entry), configuration),
          ...bindConnectorValues(
            entry.body.preparedInput(prepareEntryTemplateParameters),
            invocation,
          ),
        };
        const extend = {
          ...Object.fromEntries(
            Object.entries(resolved).map(([name, value]) => [name, { '@expr/literal': value }]),
          ),
          [TEMPLATE_REGISTRY_KEY]: { '@expr/literal': bodyRegistry },
        };
        const scoped = expr('@expr/context', { extend, expression: body });
        return from === null ? scoped : applyOperator(scoped, from);
      }),
    );
  }
}

/**
 * The prepared parameter schema of the `partial` template that `entry` uses,
 * which the template node keeps, or `null` for an entry that takes no
 * configuration parameters.
 */
function configurationParameters(entry: ResolvedConnectorEntry): PreparedTemplateParameters | null {
  return entry.parameterized === null
    ? null
    : entry.parameterized.preparedParameters(prepareEntryTemplateParameters);
}

/**
 * `supplied` over the defaults of `prepared`, validated against it. A `null`
 * schema declares no value, so any supplied value is rejected.
 */
function bindConnectorValues(
  prepared: PreparedTemplateParameters | null,
  supplied: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return prepared === null
    ? bindReferenceParameters(supplied, 'Connector')
    : bindTemplateParameters(prepared, supplied, 'Connector');
}

const NO_VALUES: Observable<Record<string, unknown>> = of({});

/** Evaluates each named value in its slot of `slots` and emits them as one record. */
function values$(
  slots: ExpressionSlotRecord,
  values: Record<string, unknown>,
): Observable<Record<string, unknown>> {
  const names = Object.keys(values);
  if (names.length === 0) {
    slots.set({});
    return NO_VALUES;
  }
  const expressions: Record<string, Expression> = Object.create(null);
  for (const name of names) {
    expressions[name] = asExpression(values[name]);
  }
  slots.set(expressions);
  const outputs = slots.outputs$;
  return combineLatest(names.map((name) => outputs[name])).pipe(
    map((resolved) => Object.fromEntries(names.map((name, index) => [name, resolved[index]]))),
  );
}

/** The template registry of `context`; fails when `context` has none. */
function templateRegistry$(context: ReadableContext): Observable<TemplateRegistry> {
  return optionalContextValue$(TemplateRegistryContext, context).pipe(
    distinctUntilChanged(),
    map((value) => {
      if (value === undefined) {
        throw new ContextKeyNotFoundError(TemplateRegistryContext, context);
      }
      return TemplateRegistry.from(value);
    }),
  );
}

export { ConnectExpression as connectCompiler };
