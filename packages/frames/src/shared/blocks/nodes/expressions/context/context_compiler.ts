import type { Observable } from 'rxjs';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  ExprContextValueInput,
  ExprContextOperatorProps,
} from '@noemata/frames-schema/blocks/nodes/expressions/context/context_schema.ts';
import { isInvocationOperator } from '../../../../effects/invocation_operator.ts';
import type { Context } from '../../../runtime/context/context.ts';
import type { ContextReadLedger } from '../../../runtime/context/context_read_ledger.ts';
import { RecordingContext } from '../../../runtime/context/recording_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { slotBinding$ } from '../../../util/slot_binding.ts';
import {
  extendEntryContext,
  extendEntryExpression,
  publishedEntry,
  publishExtendEntries,
} from '../../blocks/context/use_extended_values.ts';

type ExprContextInput =
  ExprContextValueInput | OperableExpressionInput<ExprContextOperatorProps | ExprContextValueInput>;

type ExprContextProps = ExprContextValueInput | ExprContextOperatorProps;

/**
 * `@expr/context`: the expression-level `extend`.
 *
 * Publishes into a real child context rather than a flat overlay, so an
 * `extend` map means the same thing here as on `@block/context`: entries
 * resolve each other, and an entry's own key falls through to the ancestors.
 * The child descends from `env.context`, so an `@expr/context` inside a
 * `@block/context`'s `extend` resolves against the scope that block opens.
 *
 * Each entry keeps its instance in its own slot. A changed `extend` recompiles
 * only entries whose inputs changed. If an entry suspends, `next` compiles the
 * remaining entries before rethrowing the signal.
 *
 * `output$` preserves the wrapped expression's `Subject` when it has one.
 */
class ContextExpression extends ExpressionInstance<ExprContextInput, unknown> {
  private readonly child: Context;
  /** The ledger that records the reads of the entries and the wrapped expression; `undefined` when `env.context` records nothing. */
  private readonly ledger: ContextReadLedger | undefined;
  private readonly source: ExpressionSlot<unknown>;
  private readonly body: ExpressionSlot<unknown>;
  /** The entries of the latest `extend`; null-prototype, so any authored key is safe. */
  private entries: Record<string, ExtendEntry> = Object.create(null);
  private input: ExprContextInput | null = null;
  private extend: ContextExtend | null = null;
  private from: Expression | null = null;
  /** The parts {@link expression} was built from, so an unchanged wrapped expression keeps its identity. */
  private parts: ExpressionParts | null = null;
  private expression: Expression | null = null;
  /** What the body evaluates: {@link expression}, applied to the source when it is an operator. */
  private scoped: Expression | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.ledger = env.context instanceof RecordingContext ? env.context.ledger : undefined;
    this.child = env.context.createChild() as Context;
    this.source = new ExpressionSlot<unknown>(env);
    this.body = new ExpressionSlot<unknown>(
      env.withContext(this.ledger === undefined ? this.child : this.ledger.recording(this.child)),
    );
  }

  get output$(): Observable<unknown> {
    return slotBinding$(this.body);
  }

  next(input: ExprContextInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } =
      Array.isArray(input) || 'from' in input
        ? normalizeOperableExpressionInput(input)
        : { from: null, props: input };
    const previous = this.expression;
    const expression = this.wrappedExpression(props);
    // The source resolves outside the child scope, even when it reads a shadowed name.
    if (from !== null) {
      this.source.set(from);
    }
    if (props.extend !== this.extend) {
      this.publish(props.extend);
      this.extend = props.extend;
    }
    if (
      this.input === null ||
      (from === null) !== (this.from === null) ||
      expression !== previous
    ) {
      this.scoped =
        from === null || expression === null || !isInvocationOperator(expression)
          ? expression
          : ({
              '@expr/pipeline': { from: { '@expr/raw': this.source.output$ }, steps: [expression] },
            } as Expression);
      this.from = from;
    }
    this.body.set(this.scoped);
    this.input = input;
  }

  dispose(): void {
    for (const key in this.entries) {
      this.entries[key].slot.dispose();
    }
    this.entries = Object.create(null);
    this.source.dispose();
    this.body.dispose();
    this.child.dispose();
  }

  /** Compiles and publishes the entries of `extend`, and disposes the entries of removed keys. */
  private publish(extend: ContextExtend): void {
    const previous = this.entries;
    const entries: Record<string, ExtendEntry> = Object.create(null);
    for (const key in extend) {
      entries[key] =
        previous[key] ??
        new ExtendEntry(
          this.child,
          key,
          new ExpressionSlot(
            this.env.withContext(extendEntryContext(this.child, key, this.ledger)),
          ),
        );
    }
    for (const key in previous) {
      if (!(key in entries)) {
        previous[key].slot.dispose();
      }
    }
    this.entries = entries;
    const published = publishExtendEntries(this.child, Object.keys(extend), (key) =>
      entries[key].evaluate(extend[key]),
    );
    this.child.update(published);
  }

  /**
   * The expression `props` wraps: its `expression`, or the props' own
   * `@expr/*` key as an expression, or `null`. Built again only when that part
   * of `props` changed.
   */
  private wrappedExpression(props: ExprContextProps): Expression | null {
    const parts = expressionParts(props);
    const previous = this.parts;
    this.parts = parts;
    if (
      previous !== null &&
      parts !== null &&
      previous.type === parts.type &&
      previous.value === parts.value &&
      previous.explicit === parts.explicit
    ) {
      return this.expression;
    }
    this.expression =
      parts === null ? null : ((parts.explicit ?? { [parts.type]: parts.value }) as Expression);
    return this.expression;
  }
}

/** Marks an {@link ExtendEntry} without an evaluated input. */
const UNSET: unique symbol = Symbol('unset');

/** One `extend` entry of a {@link ContextExpression}: its slot and the binding it publishes. */
class ExtendEntry {
  readonly slot: ExpressionSlot<unknown>;
  private readonly context: Context;
  private readonly key: string;
  /** The input {@link binding} was evaluated for; {@link UNSET} before the first evaluation and after one that threw. */
  private input: ContextExtend[string] | typeof UNSET = UNSET;
  /** The output of {@link slot} that {@link binding} publishes. */
  private compiled: Observable<unknown> | null = null;
  private binding: Observable<unknown> | null = null;

  constructor(context: Context, key: string, slot: ExpressionSlot<unknown>) {
    this.context = context;
    this.key = key;
    this.slot = slot;
  }

  /** The binding the entry publishes for `input`. */
  evaluate(input: ContextExtend[string]): Observable<unknown> {
    if (input === this.input && this.binding !== null) {
      return this.binding;
    }
    this.input = UNSET;
    this.slot.set(extendEntryExpression(this.key, input));
    const compiled = slotBinding$(this.slot);
    if (compiled !== this.compiled || this.binding === null) {
      this.compiled = compiled;
      this.binding = publishedEntry(this.context, this.key, compiled);
    }
    this.input = input;
    return this.binding;
  }
}

/** The parts of the props of an `@expr/context` that its wrapped expression is built from. */
interface ExpressionParts {
  type: string;
  value: unknown;
  /** The authored `expression`, kept so errors retain its source pointer; `null` when the props carry the `@expr/*` key. */
  explicit: object | null;
}

function expressionParts(props: ExprContextProps): ExpressionParts | null {
  const record = props as Record<string, unknown>;
  const explicit = record['expression'];
  if (explicit != null) {
    const expression = explicit as Record<string, unknown>;
    const type = findExprKey(expression);
    return type === undefined ? null : { type, value: expression[type], explicit: expression };
  }
  const type = findExprKey(record);
  return type === undefined ? null : { type, value: record[type], explicit: null };
}

function findExprKey(record: Record<string, unknown>): string | undefined {
  return Object.keys(record).find((key) => key.startsWith('@expr/') && record[key] != null);
}

export default ContextExpression;
