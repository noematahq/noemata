import { NEVER } from 'rxjs';
import type { Column } from '@noemata/table/column.ts';
import { Row } from '@noemata/table/row.ts';
import type { Scalar } from '@noemata/table/scalar.ts';
import { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprCELInput } from '@noemata/frames-schema/blocks/nodes/expressions/cel/cel_schema.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import type { SourceStream } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { shallowEqual } from '../../../util/shallow_equal.ts';
import { compileCEL, type CompiledCELExpression } from './compile.ts';
import { evaluateCELColumn } from './evaluate_column.ts';
import type { CELContextVar } from './schema.ts';

/** A compiled CEL expression and the values of the context identifiers it reads. */
interface CELProgram {
  compiled: CompiledCELExpression;
  contextValues: Record<string, CELContextVar>;
}

const NO_NAMES: readonly string[] = [];

/**
 * `@expr/cel`. Evaluates a CEL expression against a polymorphic source and
 * produces a value of the matching kind:
 *
 * - `Table` → `Column`. Per-row evaluation; the resulting column has
 *   one cell per row, with column-name identifiers bound to their
 *   per-row cells.
 * - `Row`   → `Scalar`. Row fields bind by name.
 *
 * The expression is compiled once per expression string. Identifiers found
 * in the instance context are read from that context; other identifiers are
 * resolved against each source row. The expression is evaluated whenever the
 * source or a context value changes.
 *
 * `from` is evaluated in the `from` slot. A changed expression string or a
 * changed set of context identifiers replaces the program the source values
 * are evaluated with, without re-running `from`.
 * Changing both the program and `from` waits for the new source to emit.
 */
class CELExpression extends ExpressionInstance<ExprCELInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot<unknown>;
  private readonly program$ = new SwitchedOutput<CELProgram>(this.env.owner);
  private readonly stages: Stages;
  private readonly evaluated$: SourceStream<unknown>;
  private input: ExprCELInput | null = null;
  /** The source input, or `null` before the first input. */
  private fromInput: Expression | null = null;
  private expression: string | null = null;
  private compiled: CompiledCELExpression | null = null;
  /** The identifiers of {@link compiled} that the context declares, in AST order. */
  private names: readonly string[] = NO_NAMES;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot<unknown>(env);
    this.stages = new Stages(env);
    this.evaluated$ = this.stages.map([this.from, this.program$], evaluate);
  }

  next(input: ExprCELInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    const expression = typeof props === 'string' ? props : props.expression;
    const compiled = expression === this.expression ? this.compiled! : compileCEL(expression);
    const context = this.env.context;
    const names: string[] = [];
    for (const name of compiled.identifiers) {
      if (context.has(name)) {
        names.push(name);
      }
    }
    const programChanged = compiled !== this.compiled || !shallowEqual(names, this.names);
    if (this.input !== null && programChanged && from !== this.fromInput) {
      // The batch may flush before the new source emits; discard the previous source value.
      this.output$.next(NEVER);
    }
    this.from.set(from);
    if (programChanged) {
      this.program$.next(celProgram$(compiled, names, context, this.stages));
    }
    this.output$.next(this.evaluated$);
    this.input = input;
    this.fromInput = from;
    this.expression = expression;
    this.compiled = compiled;
    this.names = names;
  }

  dispose(): void {
    this.from.dispose();
    this.program$.complete();
    this.stages.dispose();
    this.output$.complete();
  }
}

/**
 * The program that evaluates `compiled` with the values of the context
 * identifiers `names`. It emits again when one of those values changes.
 */
function celProgram$(
  compiled: CompiledCELExpression,
  names: readonly string[],
  context: ReadableContext,
  stages: Stages,
): SourceStream<CELProgram> {
  const program = (...values: unknown[]): CELProgram => {
    const contextValues: Record<string, CELContextVar> = {};
    for (let i = 0; i < names.length; i++) {
      contextValues[names[i]] = { value: values[i] };
    }
    return { compiled, contextValues };
  };
  return stages.map(
    names.map((name) => context.value$(name)),
    program,
  );
}

/**
 * Polymorphic dispatch — output kind mirrors input kind (see the class
 * docstring). Each branch reduces to one call to {@link evaluateCELColumn}
 * against a virtual table, plus a small post-processing step to repackage the
 * column into the right output shape.
 */
function evaluate(source: unknown, { compiled, contextValues }: CELProgram): Column | Scalar {
  if (source instanceof Table) {
    return evaluateCELColumn(compiled, source, contextValues);
  }
  if (source instanceof Row) {
    const rowTable = source.table.slice(source.index, source.index + 1);
    // Single-row table → the cell at row 0 is the scalar result, carrying
    // its type and any meta (e.g. a native struct/list value).
    return evaluateCELColumn(compiled, rowTable, contextValues).at(0);
  }
  throw new Error(`CEL can only be evaluated against a table or a row`);
}

export default CELExpression;
