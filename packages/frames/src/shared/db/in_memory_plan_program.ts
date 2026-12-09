import type { Column as ArrowColumn, Field } from '@uwdata/flechette';
import {
  analyzeAround,
  type InMemoryExpressionAnalysis,
} from '@noemata/sql/plan/analyze_in_memory_expression.ts';
import { equalInstructionFields } from '@noemata/sql/plan/in_memory_expression_identity.ts';
import { InMemoryFragmentCode } from '@noemata/sql/plan/in_memory_fragment_code.ts';
import type {
  InMemoryExpression,
  InMemoryLiteral,
  InMemoryScalar,
} from '@noemata/sql/plan/query_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  compiledFragmentCode,
  compileInMemoryScalar,
  compileInMemoryScalarInstruction,
  oncePerExecutionOfUse,
  readArgument,
  unsuppliedParameter,
  type InMemoryArgumentsEvaluate,
  type InMemoryFragmentArguments,
} from './in_memory_expression.ts';

export interface PreparedInMemoryExpression extends InMemoryExpressionAnalysis {
  /** A successfully evaluated immutable constant has no remaining observable work. */
  requiresEvaluation(): boolean;
  read(row: number): InMemoryScalar;
  /** A function form of {@link read} for callers that pass the reader separately. */
  readonly reader: (row: number) => InMemoryScalar;
}

/** Whether a join's ON predicate holds for a row of each side. */
export type InMemoryJoinMatch = (left: number, right: number) => boolean;

/**
 * The kind of an argument source, in the low {@link KIND_BITS} bits of its
 * entry in {@link PreparedExpression.sources}. The bits above hold a column's
 * position or a parameter's index.
 */
const COLUMN = 0;
const PARAMETER = 1;
/** A constant, whose value is at the argument's index in {@link PreparedExpression.values}. */
const VALUE = 2;
/** A prepared expression, which is at the argument's index in {@link PreparedExpression.values}. */
const NESTED = 3;
const KIND_BITS = 2;
const KIND_MASK = (1 << KIND_BITS) - 1;

/** The most prepared expressions a program compares a new expression with one by one. */
const LINEAR = 16;
/** The number of buckets a program starts with past {@link LINEAR} expressions, a power of two. */
const BUCKETS = 64;

/** The origin of a prepared column, parameter or constant, which reads its only argument. */
const READ_LEAF = readArgument(0);
/** The origin of a prepared instruction other than a fragment use or a leaf. */
const INSTRUCTION = Object.freeze({});

const ROW_EFFECTS: InMemoryExpressionAnalysis = {
  rowDependent: true,
  mayThrow: false,
  volatile: false,
};
const CONSTANT_EFFECTS: InMemoryExpressionAnalysis = {
  rowDependent: false,
  mayThrow: false,
  volatile: false,
};

/** The columns of a frame or join side without a bound table. */
const NO_COLUMNS: readonly ArrowColumn<unknown>[] = [];
/** The parameters of a frame outside a run. */
const NO_PARAMETERS: readonly InMemoryLiteral[] = [];

/** The columns and parameter values of the operation a program is bound to. */
class ExpressionFrame {
  children: readonly ArrowColumn<unknown>[] = NO_COLUMNS;
  parameters: readonly InMemoryLiteral[] = NO_PARAMETERS;
  /**
   * The key of row 0 of the current binding. Keys of later bindings start
   * above every row of the earlier ones, so a key names a binding and a row.
   */
  base = 0;
  #next = 0;
  /** The key of the binding and row each column position's kept value was read at. */
  #columnKeys = new Float64Array(0);
  #columnValues: InMemoryScalar[] = [];
  /**
   * The values kept for the current execution, as triples of the owner that
   * keeps the value, the function that computed it, and the value.
   */
  readonly #executionValues: unknown[] = [];

  bind(table: Table): void {
    this.children = table.toArrow().children;
    this.base = this.#next;
    this.#next = this.base + table.numRows + 1;
    const width = this.children.length;
    if (this.#columnKeys.length < width) {
      this.#columnKeys = new Float64Array(width).fill(-1);
      this.#columnValues = new Array<InMemoryScalar>(width).fill(null);
    }
  }

  /** Drops the bound columns and kept values and advances the row key past this binding. */
  unbind(): void {
    this.children = NO_COLUMNS;
    this.#columnValues.fill(null);
    this.base = this.#next;
    this.#next += 1;
  }

  /**
   * The value `compute` returns for `argument`, computed on the first call of
   * the execution for `owner` and `compute`. `compute` reads only values that
   * are constant within the execution.
   */
  oncePerExecution<A, T>(owner: object, compute: (argument: A) => T, argument: A): T {
    const values = this.#executionValues;
    for (let index = 0; index < values.length; index += 3) {
      if (values[index] === owner && values[index + 1] === compute) {
        return values[index + 2] as T;
      }
    }
    const value = compute(argument);
    values.push(owner, compute, value);
    return value;
  }

  /** Drops the values kept for the execution. */
  dropExecutionValues(): void {
    this.#executionValues.length = 0;
  }

  /** The value of the column at `position` in `row`, read once per row of a binding. */
  column(position: number, row: number): InMemoryScalar {
    const key = this.base + row;
    if (this.#columnKeys[position] !== key) {
      this.#columnValues[position] = this.children[position]!.at(row) as InMemoryScalar;
      this.#columnKeys[position] = key;
    }
    return this.#columnValues[position]!;
  }
}

/**
 * A 32-bit key composed from the id of `origin`, the argument count and the
 * first two argument sources, where a nested argument contributes the index
 * of its prepared expression. Equal expressions have equal keys; the key
 * reads ids and positions, never a constant's value.
 */
function structuralKey(
  origin: object,
  sources: Int32Array,
  values: readonly unknown[],
  start: number,
  count: number,
): number {
  let key = Math.imul(
    origin instanceof InMemoryFragmentCode ? origin.id : origin === INSTRUCTION ? 1 : 0,
    0x9e3779b1,
  );
  key = Math.imul(key ^ count, 0x85ebca77);
  for (let index = 0; index < count && index < 2; index++) {
    const source = sources[start + index]!;
    const part =
      (source & KIND_MASK) === NESTED
        ? ((values[start + index] as PreparedExpression).index << KIND_BITS) | NESTED
        : source;
    key = Math.imul(key ^ part, 0xc2b2ae3d);
  }
  return key ^ (key >>> 16);
}

/** The values of a prepared expression none of whose arguments is a constant or a prepared expression. */
const NO_VALUES: readonly unknown[] = [];

/** The `count` argument sources of `sources` from `start`, as a plain array. */
function copiedSources(sources: Int32Array, start: number, count: number): number[] {
  // An array of the exact length; `push` would reserve room for more elements.
  const copy = new Array<number>(count);
  for (let index = 0; index < count; index++) {
    copy[index] = sources[start + index]!;
  }
  return copy;
}

/**
 * The `count` argument values of `values` from `start`, or {@link NO_VALUES}
 * when no argument whose source `sources` holds is a constant or a prepared
 * expression.
 */
function copiedValues(
  sources: Int32Array,
  values: readonly unknown[],
  start: number,
  count: number,
): readonly unknown[] {
  for (let index = 0; index < count; index++) {
    if ((sources[start + index]! & KIND_MASK) >= VALUE) {
      return values.slice(start, start + count);
    }
  }
  return NO_VALUES;
}

/** Adds `expression` to the bucket of `buckets` its key selects. */
function link(buckets: Int32Array, expression: PreparedExpression): void {
  const bucket = expression.key & (buckets.length - 1);
  expression.next = buckets[bucket]!;
  buckets[bucket] = expression.index;
}

/** Holds both join inputs and the current row pair used by an ON predicate. */
class JoinFrame {
  left: readonly ArrowColumn<unknown>[] = NO_COLUMNS;
  right: readonly ArrowColumn<unknown>[] = NO_COLUMNS;
  leftRow = 0;
  rightRow = 0;
}

/**
 * An expression prepared once for a plan: compiled code, which a fragment
 * use shares with every use of its code, and the source of each argument the
 * code reads, as data. Within one binding, it keeps the value of the last row
 * it evaluated, so an expression that several columns share evaluates once
 * per row.
 */
class PreparedExpression implements PreparedInMemoryExpression, InMemoryFragmentArguments {
  /**
   * The fragment code of a fragment use, {@link INSTRUCTION} for any other
   * instruction and {@link READ_LEAF} for a column, parameter or constant.
   * Expressions of one origin with equal sources, values and, for an
   * instruction, equal fields are one expression.
   */
  readonly origin: object;
  /** The expression object this expression was first prepared for. */
  readonly instruction: InMemoryExpression<number>;
  /**
   * The kind of each argument and, above {@link KIND_BITS}, its column
   * position or parameter index. A plain array of small integers takes less
   * memory than a typed array of a few elements.
   */
  readonly sources: readonly number[];
  /**
   * The constant or prepared expression of each {@link VALUE} or
   * {@link NESTED} argument, and `null` for others; {@link NO_VALUES} when
   * no argument is a constant or a prepared expression.
   */
  readonly values: readonly unknown[];
  readonly rowDependent: boolean;
  readonly mayThrow: boolean;
  readonly volatile: boolean;
  readonly #evaluate: InMemoryArgumentsEvaluate;
  readonly #frame: ExpressionFrame;
  /** The position of this expression in its program's list of prepared expressions. */
  readonly index: number;
  /** The structural key that chains this expression in its program's buckets (see {@link structuralKey}). */
  readonly key: number;
  /** The index of the next expression in this expression's bucket chain, or -1. */
  next = -1;
  /** The row the code evaluates, which {@link argument} reads. */
  row = 0;
  /** The binding and row of {@link #value}; below the binding's base when unevaluated. */
  #key = -1;
  #value: InMemoryScalar = null;

  constructor(
    origin: object,
    instruction: InMemoryExpression<number>,
    sources: readonly number[],
    values: readonly unknown[],
    analysis: InMemoryExpressionAnalysis,
    evaluate: InMemoryArgumentsEvaluate,
    frame: ExpressionFrame,
    index: number,
    key: number,
  ) {
    this.index = index;
    this.key = key;
    this.origin = origin;
    this.instruction = instruction;
    this.sources = sources;
    this.values = values;
    this.rowDependent = analysis.rowDependent;
    this.mayThrow = analysis.mayThrow;
    this.volatile = analysis.volatile;
    this.#evaluate = evaluate;
    this.#frame = frame;
  }

  #reader: ((row: number) => InMemoryScalar) | undefined;

  requiresEvaluation(): boolean {
    return this.volatile || (this.mayThrow && (this.rowDependent || this.#key < this.#frame.base));
  }

  read(row: number): InMemoryScalar {
    const key = this.#frame.base + (this.rowDependent ? row : 0);
    if (this.volatile || this.#key !== key) {
      this.row = row;
      this.#value = this.#evaluate(this);
      this.#key = key;
    }
    return this.#value;
  }

  argument(index: number): InMemoryScalar {
    const source = this.sources[index]!;
    switch (source & KIND_MASK) {
      case COLUMN:
        return this.#frame.column(source >> KIND_BITS, this.row);
      case PARAMETER:
        return this.#frame.parameters[source >> KIND_BITS]!;
      case VALUE:
        return this.values[index] as InMemoryScalar;
      default:
        return (this.values[index] as PreparedExpression).read(this.row);
    }
  }

  /** Whether this expression reads the `count` sources and values that `sources` and `values` hold from `start`. */
  reads(sources: Int32Array, values: readonly unknown[], start: number, count: number): boolean {
    const own = this.sources;
    if (own.length !== count) {
      return false;
    }
    for (let index = 0; index < count; index++) {
      const source = own[index]!;
      if (
        source !== sources[start + index] ||
        ((source & KIND_MASK) >= VALUE && !Object.is(this.values[index], values[start + index]))
      ) {
        return false;
      }
    }
    return true;
  }

  get reader(): (row: number) => InMemoryScalar {
    let reader = this.#reader;
    if (reader === undefined) {
      reader = (row) => this.read(row);
      this.#reader = reader;
    }
    return reader;
  }

  oncePerExecution<T>(compute: (use: InMemoryFragmentArguments) => T): T {
    return this.#frame.oncePerExecution(this, compute, this);
  }

  /** Drops the kept value. */
  release(): void {
    this.#value = null;
  }
}

/**
 * The prepared expressions of one plan, kept for the plan's executions. Each
 * expression is prepared once, with column and parameter reads that go to
 * the table and parameter values of the current binding. Equal expressions
 * of the plan's operations are one prepared expression.
 */
export class InMemoryPlanProgram {
  /**
   * The prepared form of each expression object of the plan. Every execution
   * with this program passes the same expression objects, which live as long
   * as the plan and this program.
   */
  readonly #prepared = new Map<InMemoryExpression<number>, PreparedExpression>();
  /**
   * The prepared expressions, by index, whose kept values are cleared when a
   * scope ends.
   */
  readonly #preparedList: PreparedExpression[] = [];
  /**
   * The index of the first prepared expression of each bucket, or -1;
   * `null` while the program holds at most {@link LINEAR} expressions. An
   * expression is in the bucket its structural key selects, so
   * {@link #composed} compares a new expression with the expressions of one
   * bucket. The bucket count doubles when the program holds more expressions.
   */
  #buckets: Int32Array | null = null;
  /**
   * The argument sources and values of the expressions being prepared, from
   * the outermost to the innermost; {@link #top} is where the next begins.
   */
  #sources = new Int32Array(16);
  readonly #values: unknown[] = [];
  #top = 0;
  readonly #frame = new ExpressionFrame();
  /** The compiled ON predicate of each join predicate object of the plan. */
  readonly #joins = new Map<InMemoryExpression<number>, (rows: JoinFrame) => InMemoryScalar>();
  readonly #join = new JoinFrame();
  /** The highest parameter index an expression or table operation reads; -1 for none. */
  #parameterLimit = -1;
  /**
   * The output field list of each projection and aggregate operation of the
   * plan, with the input field list it was built from. An execution over the
   * same input field list returns the same output field list, which
   * `ArrowTransportSchemas` uses to find the encoded result schema without
   * hashing it. An entry is replaced when the input field list differs.
   */
  readonly #fields = new Map<object, { input: readonly Field[] | null; output: Field[] }>();

  /**
   * Runs one plan execution with `parameters` and clears them, and the
   * values kept for the execution, when `work` returns or throws.
   */
  run<T>(parameters: readonly InMemoryLiteral[], work: () => T): T {
    if (this.#parameterLimit >= parameters.length) {
      throw unsuppliedParameter(this.#parameterLimit);
    }
    this.#frame.parameters = parameters;
    try {
      return work();
    } finally {
      this.#frame.parameters = NO_PARAMETERS;
      this.#frame.dropExecutionValues();
    }
  }

  /**
   * Returns the fields built for this operation and input field list, or calls
   * `build` when the input field list differs. Pass `null` when the output
   * fields depend only on the operation.
   */
  outputFields(operation: object, input: readonly Field[] | null, build: () => Field[]): Field[] {
    const kept = this.#fields.get(operation);
    if (kept !== undefined && kept.input === input) {
      return kept.output;
    }
    const output = build();
    this.#fields.set(operation, { input, output });
    return output;
  }

  /** Reads a runtime constant from the current {@link run}, including constants used by table operations. */
  parameter(index: number): InMemoryLiteral {
    this.#requireParameter(index);
    return this.#frame.parameters[index]!;
  }

  /**
   * Runs `work` with a prepare function for expressions over `table`. Clears
   * the table binding and cached expression values when `work` returns or
   * throws. The prepare function throws if called after `work` ends.
   */
  scope<T>(
    table: Table,
    work: (prepare: (expression: InMemoryExpression<number>) => PreparedInMemoryExpression) => T,
  ): T {
    const frame = this.#frame;
    frame.bind(table);
    const base = frame.base;
    try {
      return work((expression) => {
        if (base !== frame.base) {
          throw new Error('An in-memory expression scope was used after the scope ended.');
        }
        return this.#prepare(expression);
      });
    } finally {
      frame.unbind();
      const prepared = this.#preparedList;
      for (let index = 0; index < prepared.length; index += 1) {
        prepared[index]!.release();
      }
    }
  }

  /**
   * Runs `work` with a function that tests row pairs against the join's ON
   * `predicate`, or with `null` when the join has no predicate. Clears both
   * table bindings when `work` returns or throws.
   */
  join<T>(
    predicate: InMemoryExpression<number> | null,
    left: Table,
    right: Table,
    work: (match: InMemoryJoinMatch | null) => T,
  ): T {
    if (predicate === null) {
      return work(null);
    }
    const evaluate = this.#joinPredicate(predicate);
    const rows = this.#join;
    rows.left = left.toArrow().children;
    rows.right = right.toArrow().children;
    try {
      return work((leftRow, rightRow) => {
        rows.leftRow = leftRow;
        rows.rightRow = rightRow;
        return evaluate(rows) === true;
      });
    } finally {
      rows.left = NO_COLUMNS;
      rows.right = NO_COLUMNS;
    }
  }

  readonly #parameter = (index: number) => {
    this.#requireParameter(index);
    const frame = this.#frame;
    return () => frame.parameters[index]!;
  };

  /** Keeps a value of a join predicate in the frame for the execution. */
  readonly #joinValue = <T>(compute: (rows: JoinFrame) => T) => {
    const frame = this.#frame;
    return (rows: JoinFrame): T => frame.oncePerExecution(rows, compute, rows);
  };

  #requireParameter(index: number): void {
    if (index >= this.#frame.parameters.length) {
      throw unsuppliedParameter(index);
    }
    this.#parameterLimit = Math.max(this.#parameterLimit, index);
  }

  /**
   * The prepared expression of `expression`: the one prepared for the same
   * object, or an equal one, or a new one. A fragment use evaluates its
   * code's shared compilation; any other instruction compiles once, with
   * each operand read as an argument. An execution parameter that an
   * instruction holds as an `InMemoryExecutionValue` is read from the
   * current {@link run}.
   */
  #prepare(expression: InMemoryExpression<number>): PreparedExpression {
    let prepared = this.#prepared.get(expression);
    if (prepared === undefined) {
      prepared = this.#find(expression);
      this.#prepared.set(expression, prepared);
    }
    return prepared;
  }

  #find(expression: InMemoryExpression<number>): PreparedExpression {
    if ('fragment' in expression) {
      const { code, arguments: operands } = expression.fragment;
      return this.#composed(expression, code, code, operands, compiledFragmentCode(code));
    }
    if ('column' in expression || 'parameter' in expression || 'literal' in expression) {
      return this.#composed(expression, READ_LEAF, CONSTANT_EFFECTS, [expression], READ_LEAF);
    }
    const operands: InMemoryExpression<number>[] = [];
    const evaluate = compileInMemoryScalarInstruction<InMemoryFragmentArguments>(
      expression,
      readArgument,
      (operand) => {
        operands.push(operand);
        return readArgument(operands.length - 1);
      },
      this.#parameter,
      oncePerExecutionOfUse,
    );
    return this.#composed(expression, INSTRUCTION, CONSTANT_EFFECTS, operands, evaluate);
  }

  /**
   * The prepared expression of `origin` over `operands`: an equal one when
   * the program has it, or a new one that evaluates `evaluate`. `own`
   * holds the effects of a fragment's code apart from its arguments.
   */
  #composed(
    expression: InMemoryExpression<number>,
    origin: object,
    own: Pick<InMemoryExpressionAnalysis, 'mayThrow' | 'volatile'>,
    operands: readonly InMemoryExpression<number>[],
    evaluate: InMemoryArgumentsEvaluate,
  ): PreparedExpression {
    const count = operands.length;
    const start = this.#top;
    if (this.#sources.length < start + count) {
      const grown = new Int32Array(Math.max(this.#sources.length * 2, start + count));
      grown.set(this.#sources);
      this.#sources = grown;
    }
    const values = this.#values;
    let rowDependent = false;
    let mayThrow = own.mayThrow;
    let volatile = own.volatile;
    this.#top = start + count;
    try {
      for (let index = 0; index < count; index++) {
        const operand = operands[index]!;
        let source: number;
        let value: unknown = null;
        if ('column' in operand) {
          source = (operand.column.ref << KIND_BITS) | COLUMN;
          rowDependent = true;
        } else if ('parameter' in operand) {
          this.#requireParameter(operand.parameter.index);
          source = (operand.parameter.index << KIND_BITS) | PARAMETER;
        } else if ('literal' in operand) {
          source = VALUE;
          value = operand.literal.value;
        } else {
          const nested = this.#prepare(operand);
          source = NESTED;
          value = nested;
          rowDependent ||= nested.rowDependent;
          mayThrow ||= nested.mayThrow;
          volatile ||= nested.volatile;
        }
        // A nested preparation can replace the array.
        this.#sources[start + index] = source;
        values[start + index] = value;
      }
      const sources = this.#sources;
      const prepared = this.#preparedList;
      const key = structuralKey(origin, sources, values, start, count);
      const buckets = this.#buckets;
      for (
        let at = buckets === null ? prepared.length - 1 : buckets[key & (buckets.length - 1)]!;
        at !== -1;
        at = buckets === null ? at - 1 : prepared[at]!.next
      ) {
        const candidate = prepared[at]!;
        if (
          candidate.key === key &&
          candidate.origin === origin &&
          candidate.reads(sources, values, start, count) &&
          (origin !== INSTRUCTION || equalInstructionFields(candidate.instruction, expression))
        ) {
          return candidate;
        }
      }
      const analysis =
        origin === INSTRUCTION
          ? analyzeAround(expression, {
              expressions: operands,
              effects: this.#effects(start, count),
            })
          : { rowDependent, mayThrow, volatile };
      const created = new PreparedExpression(
        origin,
        expression,
        copiedSources(sources, start, count),
        copiedValues(sources, values, start, count),
        analysis,
        evaluate,
        this.#frame,
        prepared.length,
        key,
      );
      prepared.push(created);
      this.#chain(created);
      return created;
    } finally {
      values.fill(null, start, start + count);
      this.#top = start;
    }
  }

  /**
   * Adds `created` to its bucket, creating the buckets past {@link LINEAR}
   * expressions and doubling them when the program outgrows them.
   */
  #chain(created: PreparedExpression): void {
    const prepared = this.#preparedList;
    const buckets = this.#buckets;
    if (buckets === null ? prepared.length <= LINEAR : prepared.length <= buckets.length) {
      if (buckets !== null) {
        link(buckets, created);
      }
      return;
    }
    const grown = new Int32Array(buckets === null ? BUCKETS : buckets.length * 2).fill(-1);
    for (let index = 0; index < prepared.length; index++) {
      link(grown, prepared[index]!);
    }
    this.#buckets = grown;
  }

  /** The effects of the `count` operands whose sources start at `start`. */
  #effects(start: number, count: number): InMemoryExpressionAnalysis[] {
    const effects: InMemoryExpressionAnalysis[] = new Array(count);
    for (let index = 0; index < count; index++) {
      const kind = this.#sources[start + index]! & KIND_MASK;
      effects[index] =
        kind === COLUMN
          ? ROW_EFFECTS
          : kind === NESTED
            ? (this.#values[start + index] as PreparedExpression)
            : CONSTANT_EFFECTS;
    }
    return effects;
  }

  /**
   * Compiles a join predicate once. References below the left side's width
   * read the left row; remaining references read the right row.
   */
  #joinPredicate(predicate: InMemoryExpression<number>): (rows: JoinFrame) => InMemoryScalar {
    const existing = this.#joins.get(predicate);
    if (existing !== undefined) {
      return existing;
    }
    const bind = (ref: number) => (rows: JoinFrame) => {
      const width = rows.left.length;
      return (
        ref < width ? rows.left[ref]!.at(rows.leftRow) : rows.right[ref - width]!.at(rows.rightRow)
      ) as InMemoryScalar;
    };
    const evaluate = compileInMemoryScalar(predicate, bind, this.#parameter, this.#joinValue);
    this.#joins.set(predicate, evaluate);
    return evaluate;
  }
}
