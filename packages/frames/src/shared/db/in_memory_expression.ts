import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createInMemoryExpressionAnalyzer } from '@noemata/sql/plan/analyze_in_memory_expression.ts';
import { inMemoryInstructionKey } from '@noemata/sql/plan/in_memory_expression_identity.ts';
import type { InMemoryFragmentCode } from '@noemata/sql/plan/in_memory_fragment_code.ts';
import type {
  InMemoryExecutionValue,
  InMemoryExpression,
  InMemoryLiteral,
  InMemoryScalar,
  NumberTextStyle,
} from '@noemata/sql/plan/query_plan.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import type { Table } from '@noemata/table/table.ts';
import { encodeFrameIdSegments } from '../store/frame_id.ts';
import { compileCalendarShift, shiftTemporalDuration } from './in_memory_temporal_shift.ts';
import { InMemoryNullConversionError } from './in_memory_null_conversion_error.ts';
import { InMemoryConversionError } from './in_memory_conversion_error.ts';
import { InMemoryIllegalDivisionError } from './in_memory_illegal_division_error.ts';
import { InMemoryMapSizeError } from './in_memory_map_size_error.ts';
import {
  findJSONNode,
  jsonMember,
  jsonNodeBoolean,
  jsonNodeInteger,
  jsonNodeLength,
  jsonNodeText,
} from './in_memory_json.ts';
import { parseJSONDocument, type JSONNode } from './in_memory_json_document.ts';
import { compareUTF8 } from './in_memory_utf8_order.ts';

type Evaluate<Row = number> = (row: Row) => InMemoryScalar;

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

/**
 * A 64-bit integer cast as ClickHouse converts: a 64-bit integer keeps its
 * bits and wraps to the target's signedness; a JS number (a float, or an
 * integer narrower than 64 bits, which always fits) truncates toward zero,
 * and a float below the `Int64` range becomes INT64_MIN. NaN, an infinity,
 * or a float at or above 2^63 raises. The planner takes a float operand for
 * the signed target only.
 */
function toInt64(value: Exclude<InMemoryLiteral, null>, signed: boolean): bigint {
  const wrap = signed ? BigInt.asIntN : BigInt.asUintN;
  if (typeof value !== 'number') {
    return wrap(64, BigInt(value));
  }
  if (!Number.isFinite(value)) {
    throw new InMemoryConversionError('Unexpected inf or nan to integer conversion');
  }
  const truncated = BigInt(Math.trunc(value));
  if (signed && truncated > INT64_MAX) {
    throw new InMemoryConversionError(
      `${value} is above the Int64 range; ClickHouse converts it to a value that depends on the server's CPU`,
    );
  }
  // x86-64 and arm64 both convert a float below the range to INT64_MIN.
  return wrap(64, truncated < INT64_MIN ? INT64_MIN : truncated);
}

/** Reused encoder — the `sha256_hex` executor hashes the operand's UTF-8 bytes. */
const hashEncoder = new TextEncoder();

/**
 * Specialize a binary arithmetic node at bind time. The per-row closure
 * only does the arithmetic and the null check; every branch on family,
 * bit width or signedness happens once here, at bind. Float operands run
 * through native `Number` arithmetic; 64-bit integers keep BigInt to
 * preserve overflow semantics; narrower integers use native `Number`
 * arithmetic with the wrap coerced back through BigInt (the wrap is
 * a one-instruction mask, so its cost sits under the removed per-row
 * branches).
 */
function compileArith<Row>(
  node: {
    left: InMemoryExpression<number>;
    right: InMemoryExpression<number>;
    type: InMemoryValueType;
  },
  op: 'add' | 'subtract' | 'multiply' | 'divide' | 'modulo',
  compile: (expression: InMemoryExpression<number>) => Evaluate<Row>,
  dividendMin: number | bigint | null = null,
): Evaluate<Row> {
  const left = compile(node.left);
  const right = compile(node.right);
  const type = node.type.value;
  if ('float' in type) {
    if (op === 'divide') {
      return (row) => {
        const a = left(row);
        const b = right(row);
        return a === null || b === null ? null : Number(a) / Number(b);
      };
    }
    if (op === 'modulo') {
      // ClickHouse's `ModuloImpl` for a floating result, which differs from
      // `fmod` (JS `%`) once `a / b` rounds: `1e17 % 3` is 0 here and 1 by
      // `fmod`.
      return (row) => {
        const a = left(row);
        const b = right(row);
        if (a === null || b === null) {
          return null;
        }
        const x = Number(a);
        const y = Number(b);
        return x - Math.trunc(x / y) * y;
      };
    }
    if (op === 'add') {
      return (row) => {
        const a = left(row);
        const b = right(row);
        return a === null || b === null ? null : Number(a) + Number(b);
      };
    }
    if (op === 'subtract') {
      return (row) => {
        const a = left(row);
        const b = right(row);
        return a === null || b === null ? null : Number(a) - Number(b);
      };
    }
    return (row) => {
      const a = left(row);
      const b = right(row);
      return a === null || b === null ? null : Number(a) * Number(b);
    };
  }
  if (!('integer' in type)) {
    // Every arithmetic node is planned as integer or float; anything
    // else means the planner and executor drifted.
    throw new Error(`in-memory ${op}: unexpected result type`);
  }
  const bits = type.integer.bits;
  const signed = type.integer.signed;
  const wrap = signed ? BigInt.asIntN : BigInt.asUintN;
  const min = dividendMin === null ? null : BigInt(dividendMin);
  if (op === 'divide') {
    throw new Error('in-memory divide: an integer result type');
  }
  const bigOp: (a: bigint, b: bigint) => bigint =
    op === 'add'
      ? (a, b) => a + b
      : op === 'subtract'
        ? (a, b) => a - b
        : op === 'multiply'
          ? (a, b) => a * b
          : (a, b) => {
              if (b === 0n) {
                throw new InMemoryIllegalDivisionError('Division by zero');
              }
              if (min !== null && b === -1n && a === min) {
                throw new InMemoryIllegalDivisionError(
                  'Division of minimal signed number by minus one',
                );
              }
              return a % b;
            };
  // The planner types both operands as numbers, so a cell here is never a list.
  if (bits === 64) {
    return (row) => {
      const a = left(row) as number | bigint | null;
      const b = right(row) as number | bigint | null;
      return a === null || b === null ? null : wrap(64, bigOp(BigInt(a), BigInt(b)));
    };
  }
  return (row) => {
    const a = left(row) as number | bigint | null;
    const b = right(row) as number | bigint | null;
    return a === null || b === null ? null : Number(wrap(bits, bigOp(BigInt(a), BigInt(b))));
  };
}

/**
 * What compiled code reads: the arguments of one use of a fragment's code, or
 * the operands of one instruction, at the row it evaluates.
 */
export interface InMemoryFragmentArguments {
  argument(index: number): InMemoryScalar;
  /**
   * The value `compute` returns for this use, where `compute` reads only
   * arguments that are constant within one execution. A program's prepared
   * expression computes it once per execution and drops it when the
   * execution ends; any other use computes it on every call.
   */
  oncePerExecution<T>(compute: (use: InMemoryFragmentArguments) => T): T;
}

/**
 * Returns a reader of the value `compute` returns, where `compute` reads only
 * values that are constant within one execution. The reader computes the
 * value at most once per execution where the compiler has execution state,
 * and keeps no value after the execution.
 */
export type OncePerExecution<Row> = <T>(compute: (row: Row) => T) => (row: Row) => T;

/** Reads a value that the use being evaluated keeps for the execution. */
export function oncePerExecutionOfUse<T>(
  compute: (use: InMemoryFragmentArguments) => T,
): (use: InMemoryFragmentArguments) => T {
  return (use) => use.oncePerExecution(compute);
}

/**
 * Reads a value that the compiled code computes on its first read and keeps
 * for as long as the code lives, for code compiled for one execution.
 */
export function oncePerCompilation<Row, T>(compute: (row: Row) => T): (row: Row) => T {
  let computed = false;
  let value: T | undefined;
  return (row) => {
    if (!computed) {
      value = compute(row);
      computed = true;
    }
    return value as T;
  };
}

/** Compiled code over the arguments of one use. */
export type InMemoryArgumentsEvaluate = Evaluate<InMemoryFragmentArguments>;

declare module '@noemata/sql/plan/query_plan.ts' {
  /** The executor compiles a fragment's code to a closure over one use's arguments. */
  interface InMemoryFragmentCompilations {
    scalar: Evaluate<InMemoryFragmentArguments>;
  }
}

/** The arguments and current row for one use of fragment code. */
class InMemoryFragmentUse<Row> implements InMemoryFragmentArguments {
  readonly #arguments: readonly Evaluate<Row>[];
  /**
   * The row for the current evaluation. `null` when no evaluation is active.
   */
  row: Row | null = null;

  constructor(operands: readonly Evaluate<Row>[]) {
    this.#arguments = operands;
  }

  argument(index: number): InMemoryScalar {
    return this.#arguments[index]!(this.row!);
  }

  oncePerExecution<T>(compute: (use: InMemoryFragmentArguments) => T): T {
    return compute(this);
  }
}

/** Evaluates fragment code with `row` as the current row for `use`. */
function evaluatingUse<Row>(
  use: InMemoryFragmentUse<Row>,
  evaluate: InMemoryArgumentsEvaluate,
): Evaluate<Row> {
  return (row) => {
    use.row = row;
    return evaluate(use);
  };
}

/**
 * Evaluates nested fragment code and restores the enclosing row afterward.
 * The compiled body shares `use` across evaluations, including reentrant
 * evaluations through an argument.
 */
function evaluatingNestedUse(
  use: InMemoryFragmentUse<InMemoryFragmentArguments>,
  evaluate: InMemoryArgumentsEvaluate,
): InMemoryArgumentsEvaluate {
  return (row) => {
    const enclosing = use.row;
    use.row = row;
    try {
      return evaluate(use);
    } finally {
      use.row = enclosing;
    }
  };
}

/** The readers of the first arguments, which every compilation shares. */
const ARGUMENT_READERS: InMemoryArgumentsEvaluate[] = [];

/** The code that reads argument `index` of the use it evaluates. */
export function readArgument(index: number): InMemoryArgumentsEvaluate {
  while (ARGUMENT_READERS.length <= index) {
    const next = ARGUMENT_READERS.length;
    ARGUMENT_READERS.push((use) => use.argument(next));
  }
  return ARGUMENT_READERS[index]!;
}

/** The compiled code of `code`, which every use of the code shares. */
export function compiledFragmentCode(code: InMemoryFragmentCode): InMemoryArgumentsEvaluate {
  return (code.compiled ??= compileFragmentCode(code));
}

/**
 * The value of a repeated subexpression, which its fragment code computes on
 * the first read of an evaluation and clears when the evaluation ends.
 */
class KeptValue {
  readonly #evaluate: InMemoryArgumentsEvaluate;
  /** The previously compiled kept value, which the body also clears. */
  readonly #next: KeptValue | null;
  #executionValues = false;
  #value: InMemoryScalar = null;

  constructor(evaluate: InMemoryArgumentsEvaluate, next: KeptValue | null) {
    this.#evaluate = evaluate;
    this.#next = next;
  }

  read(use: InMemoryFragmentArguments): InMemoryScalar {
    if (!this.#executionValues) {
      this.#value = this.#evaluate(use);
      this.#executionValues = true;
    }
    return this.#value;
  }

  /** Clears this value and the values of earlier repeated subexpressions. */
  clear(): void {
    this.#executionValues = false;
    this.#value = null;
    let kept = this.#next;
    while (kept !== null) {
      kept.#executionValues = false;
      kept.#value = null;
      kept = kept.#next;
    }
  }
}

/**
 * Reads a repeated subexpression's kept value. The closure captures `kept`
 * and does not retain the compiler's maps.
 */
function readingKeptValue(kept: KeptValue): InMemoryArgumentsEvaluate {
  return (use) => kept.read(use);
}

/**
 * Evaluates a fragment body and clears its kept values when evaluation ends.
 * A reentrant evaluation clears the values when it starts; the enclosing
 * evaluation then computes them again.
 */
function clearingKeptValues(
  evaluate: InMemoryArgumentsEvaluate,
  last: KeptValue,
): InMemoryArgumentsEvaluate {
  let depth = 0;
  return (use) => {
    if (depth > 0) {
      last.clear();
    }
    depth++;
    try {
      return evaluate(use);
    } finally {
      depth--;
      last.clear();
    }
  };
}

/**
 * Compiles a fragment's body once for every use of the code. A subexpression
 * that occurs more than once in the body compiles once and keeps its value
 * for the evaluation in progress. The returned closures are created by
 * module functions, so none of them holds the maps or closures of this
 * compilation.
 */
function compileFragmentCode(code: InMemoryFragmentCode): Evaluate<InMemoryFragmentArguments> {
  const analyze = createInMemoryExpressionAnalyzer<number>();
  // The instruction key of each subexpression object of the body.
  const keys = new Map<InMemoryExpression<number>, string>();
  const identify = (child: InMemoryExpression<number>): string => {
    let key = keys.get(child);
    if (key === undefined) {
      key = inMemoryInstructionKey(child, identify);
      keys.set(child, key);
    }
    return key;
  };
  // The occurrences of each subexpression of the body, with a repeated
  // subexpression's own operands counted once, as the compile below reaches them.
  const occurrences = new Map<string, number>();
  const count = (child: InMemoryExpression<number>): string => {
    const key = identify(child);
    const seen = occurrences.get(key) ?? 0;
    occurrences.set(key, seen + 1);
    if (seen === 0) {
      inMemoryInstructionKey(child, count);
    }
    return key;
  };
  count(code.body);
  let last: KeptValue | null = null;
  const compiled = new Map<string, Evaluate<InMemoryFragmentArguments>>();
  const compile = (child: InMemoryExpression<number>): Evaluate<InMemoryFragmentArguments> => {
    const key = identify(child);
    const existing = compiled.get(key);
    if (existing !== undefined) {
      return existing;
    }
    let result =
      'fragment' in child
        ? evaluatingNestedUse(
            new InMemoryFragmentUse(compileEach(child.fragment.arguments, compile)),
            compiledFragmentCode(child.fragment.code),
          )
        : compileInMemoryScalarInstruction(
            child,
            readArgument,
            compile,
            readArgument,
            oncePerExecutionOfUse,
          );
    if (
      occurrences.get(key)! > 1 &&
      !('literal' in child || 'column' in child || 'parameter' in child) &&
      !analyze(child).volatile
    ) {
      last = new KeptValue(result, last);
      result = readingKeptValue(last);
    }
    compiled.set(key, result);
    return result;
  };
  const evaluate = compile(code.body);
  return last === null ? evaluate : clearingKeptValues(evaluate, last);
}

/** Bind columns once per filter, then evaluate instructions by row index without allocating row objects. */
export function compileInMemoryExpression(
  expression: InMemoryExpression<number>,
  table: Table,
  parameters: readonly InMemoryLiteral[],
): Evaluate {
  return compileInMemoryScalar<number>(
    expression,
    (ref) => {
      const column = table.getChildAt(ref)!.toArrow();
      return (row) => column.at(row) as InMemoryScalar;
    },
    (index) => {
      if (index >= parameters.length) {
        throw unsuppliedParameter(index);
      }
      const value = parameters[index]!;
      return () => value;
    },
    oncePerCompilation,
  );
}

/**
 * Bind scalar instructions to a row accessor. `parameter` reads the value of
 * the plan's parameter constant at an index, and `once` keeps a value that
 * reads only such constants for the execution.
 */
export function compileInMemoryScalar<Row>(
  expression: InMemoryExpression<number>,
  bind: (ref: number) => Evaluate<Row>,
  parameter: (index: number) => Evaluate<Row>,
  once: OncePerExecution<Row>,
): Evaluate<Row> {
  const compile = (child: InMemoryExpression<number>): Evaluate<Row> =>
    compileInMemoryScalarInstruction(child, bind, compile, parameter, once);
  return compile(expression);
}

/** The error for a plan that reads parameter `index` where the execution supplies fewer values. */
export function unsuppliedParameter(index: number): RangeError {
  return new RangeError(`The plan reads parameter ${index}, which the execution does not supply.`);
}

/** The compiled code of each of `expressions`, compiled now. */
function compileEach<Row>(
  expressions: readonly InMemoryExpression<number>[],
  compile: (expression: InMemoryExpression<number>) => Evaluate<Row>,
): Evaluate<Row>[] {
  const compiled = new Array<Evaluate<Row>>(expressions.length);
  for (let index = 0; index < expressions.length; index++) {
    compiled[index] = compile(expressions[index]!);
  }
  return compiled;
}

/**
 * Compile one instruction with a supplied child compiler for operation-scoped
 * sharing. `parameter` reads the value of the plan's parameter constant at an
 * index, and `once` keeps a value that reads only such constants for the
 * execution.
 *
 * Every closure this function returns lives as long as the compiled code.
 * V8 gives the closures of one function scope one context, so no closure
 * here reads a parameter of this function (`compile`, `expression`, `bind`,
 * `parameter`) or a variable of its top-level scope: each branch compiles
 * its operands eagerly and copies the fields it reads at run time into
 * constants of its own block.
 */
export function compileInMemoryScalarInstruction<Row>(
  expression: InMemoryExpression<number>,
  bind: (ref: number) => Evaluate<Row>,
  compile: (expression: InMemoryExpression<number>) => Evaluate<Row>,
  parameter: (index: number) => Evaluate<Row>,
  once: OncePerExecution<Row>,
): Evaluate<Row> {
  if ('literal' in expression) {
    // Binding replaces a planned execution parameter with a `parameter` instruction.
    const { value } = expression.literal;
    return () => value;
  }
  if ('parameter' in expression) {
    return parameter(expression.parameter.index);
  }
  if ('column' in expression) {
    return bind(expression.column.ref);
  }
  if ('fragment' in expression) {
    const { code, arguments: operands } = expression.fragment;
    return evaluatingUse(
      new InMemoryFragmentUse<Row>(compileEach(operands, compile)),
      compiledFragmentCode(code),
    );
  }
  if ('duration_shift' in expression) {
    const operand = compile(expression.duration_shift.expression);
    const { milliseconds } = expression.duration_shift;
    return (row) => {
      const value = operand(row);
      return value === null ? null : shiftTemporalDuration(Number(value), milliseconds);
    };
  }
  if ('calendar_shift' in expression) {
    const calendar = expression.calendar_shift;
    const operand = compile(calendar.expression);
    // Compiled on the first non-null value: compiling converts the dialect's date bounds.
    let shift: ((value: number) => number) | undefined;
    return (row) => {
      const value = operand(row);
      return value === null ? null : (shift ??= compileCalendarShift(calendar))(Number(value));
    };
  }
  if ('cast' in expression) {
    const operand = compile(expression.cast.expression);
    const type = expression.cast.type.value;
    const reject = expression.cast.nulls === 'reject';
    return (row) => {
      // The planner casts scalars only; a list reaches no cast.
      const value = operand(row) as InMemoryLiteral;
      if (value === null) {
        if (reject) {
          throw new InMemoryNullConversionError();
        }
        return null;
      }
      return 'integer' in type
        ? type.integer.bits === 64
          ? toInt64(value, type.integer.signed)
          : Number(value)
        : 'float' in type
          ? Number(value)
          : value;
    };
  }
  if ('in' in expression) {
    const { items, nulls, negated } = expression.in;
    const operand = compile(expression.in.expression);
    // A program compares the operands of equal instructions, so every item
    // is compiled, including a literal whose value the set reads here.
    const readers = compileEach(items, compile);
    const literals: InMemoryLiteral[] = [];
    for (const item of items) {
      if ('literal' in item) {
        literals.push(item.literal.value);
      }
    }
    if (literals.length === items.length) {
      return compileMembership(operand, inMemoryMembers(literals), nulls, negated);
    }
    return compileExecutionMembership(operand, once(readingMembers(readers)), nulls, negated);
  }
  if ('coalesce' in expression) {
    const operands = compileEach(expression.coalesce.expressions, compile);
    return (row) => {
      for (const operand of operands) {
        const value = operand(row);
        if (value !== null) {
          return value;
        }
      }
      return null;
    };
  }
  if ('add' in expression) {
    return compileArith(expression.add, 'add', compile);
  }
  if ('subtract' in expression) {
    return compileArith(expression.subtract, 'subtract', compile);
  }
  if ('multiply' in expression) {
    return compileArith(expression.multiply, 'multiply', compile);
  }
  if ('divide' in expression) {
    return compileArith(expression.divide, 'divide', compile);
  }
  if ('modulo' in expression) {
    return compileArith(expression.modulo, 'modulo', compile, expression.modulo.dividend_min);
  }
  if ('to_string' in expression) {
    const operand = compile(expression.to_string.expression);
    const { style } = expression.to_string;
    return (row) => {
      const value = operand(row);
      if (value === null) {
        return null;
      }
      return typeof value === 'number' ? formatNumber(value, style) : String(value);
    };
  }
  if ('abs' in expression) {
    const operand = compile(expression.abs.expression);
    return (row) => {
      const value = operand(row);
      if (typeof value === 'bigint') {
        return value < 0n ? -value : value;
      }
      return typeof value === 'number' ? Math.abs(value) : null;
    };
  }
  if ('truth' in expression) {
    const operand = compile(expression.truth.expression);
    return (row) => {
      const value = operand(row);
      return value === null ? null : value !== 0 && value !== 0n && value !== false;
    };
  }
  if ('case' in expression) {
    const operand = expression.case.operand === null ? null : compile(expression.case.operand);
    const branches = expression.case.branches;
    const whens = new Array<Evaluate<Row>>(branches.length);
    const thens = new Array<Evaluate<Row>>(branches.length);
    for (let index = 0; index < branches.length; index++) {
      whens[index] = compile(branches[index]!.when);
      thens[index] = compile(branches[index]!.then);
    }
    const otherwise = compile(expression.case.otherwise);
    const nullsEqual = expression.case.nulls_equal;
    return (row) => {
      const value = operand?.(row) ?? null;
      for (let index = 0; index < whens.length; index++) {
        const when = whens[index]!(row);
        if (
          operand === null
            ? when === true
            : value === null || when === null
              ? nullsEqual && value === null && when === null
              : equalScalars(value, when)
        ) {
          return thens[index]!(row);
        }
      }
      return otherwise(row);
    };
  }
  if ('is_null' in expression) {
    const operand = compile(expression.is_null.expression);
    return (row) => operand(row) === null;
  }
  if ('epoch_millis' in expression) {
    const operand = compile(expression.epoch_millis.expression);
    return (row) => {
      const value = operand(row);
      if (value === null) {
        return null;
      }
      // A temporal Arrow cell reads as a JS number of milliseconds (Date is
      // not enabled on the reader). Convert to bigint to match `Int64`.
      return typeof value === 'bigint' ? value : BigInt(value as number | boolean);
    };
  }
  if ('from_epoch_millis' in expression) {
    const operand = compile(expression.from_epoch_millis.expression);
    return (row) => {
      const value = operand(row);
      // A temporal cell is a JS number of milliseconds; the planner admits
      // integer operands only, so the number is whole.
      return value === null ? null : Number(value);
    };
  }
  if ('iso_timestamp' in expression) {
    const operand = compile(expression.iso_timestamp.expression);
    return (row) => {
      const value = operand(row);
      return value === null ? null : new Date(Number(value)).toISOString();
    };
  }
  if ('replace_all' in expression) {
    const source = compile(expression.replace_all.source);
    const needle = compile(expression.replace_all.needle);
    const replacement = compile(expression.replace_all.replacement);
    return (row) => {
      const [value, find, replace] = [source(row), needle(row), replacement(row)];
      if (value === null || find === null || replace === null) {
        return null;
      }
      const text = String(value);
      return find === '' ? text : text.replaceAll(String(find), String(replace));
    };
  }
  if ('starts_with' in expression) {
    const source = compile(expression.starts_with.source);
    const prefix = compile(expression.starts_with.prefix);
    return (row) => {
      const value = source(row);
      const start = prefix(row);
      return value === null || start === null ? null : String(value).startsWith(String(start));
    };
  }
  if ('concat' in expression) {
    const parts = compileEach(expression.concat.arguments, compile);
    return (row) => {
      let out = '';
      for (const read of parts) {
        const value = read(row);
        if (value === null) {
          return null;
        }
        out += String(value);
      }
      return out;
    };
  }
  if ('sha256_hex' in expression) {
    const operand = compile(expression.sha256_hex.expression);
    return (row) => {
      const value = operand(row);
      return value === null ? null : bytesToHex(sha256(hashEncoder.encode(String(value))));
    };
  }
  if ('encode_route_segment' in expression) {
    const operand = compile(expression.encode_route_segment.expression);
    return (row) => {
      const value = operand(row);
      return value === null ? null : encodeFrameIdSegments([String(value)]);
    };
  }
  if ('list' in expression) {
    const elements = compileEach(expression.list.elements, compile);
    const coerce = listElementCoercion(expression.list.type);
    return (row) => elements.map((read) => coerce(read(row)));
  }
  if ('list_concat' in expression) {
    const arrays = compileEach(expression.list_concat.arrays, compile);
    const coerce = listElementCoercion(expression.list_concat.type);
    return (row) => {
      const out: unknown[] = [];
      for (const read of arrays) {
        const value = read(row);
        if (value === null) {
          return null;
        }
        for (const element of Array.from(listCell(value))) {
          out.push(coerce(element));
        }
      }
      return out;
    };
  }
  if ('list_slice' in expression) {
    const source = compile(expression.list_slice.source);
    const { offset } = expression.list_slice;
    return 'literal' in offset
      ? slicingAt(source, Number(offset.literal.value))
      : slicingFrom(source, parameter(offset.parameter.index));
  }
  if ('list_has' in expression) {
    const source = compile(expression.list_has.source);
    const needle = compile(expression.list_has.needle);
    return (row) => {
      const cell = source(row);
      const value = needle(row);
      if (cell === null) {
        return false;
      }
      const items = listCell(cell);
      for (let index = 0; index < items.length; index++) {
        if (equalScalars(items[index] as InMemoryScalar, value)) {
          return true;
        }
      }
      return false;
    };
  }
  if ('map' in expression) {
    const operands = compileEach(expression.map.arguments, compile);
    const entries = operands.length >> 1;
    return (row) => {
      const cell = new Array<readonly [unknown, unknown]>(entries);
      for (let entry = 0; entry < entries; entry++) {
        cell[entry] = [operands[2 * entry]!(row), operands[2 * entry + 1]!(row)];
      }
      return cell;
    };
  }
  if ('map_from_arrays' in expression) {
    const keys = compile(expression.map_from_arrays.keys);
    const items = compile(expression.map_from_arrays.items);
    return (row) => {
      const names = listCell(keys(row));
      const values = listCell(items(row));
      if (names.length !== values.length) {
        throw new InMemoryMapSizeError(names.length, values.length);
      }
      const cell = new Array<readonly [unknown, unknown]>(names.length);
      for (let entry = 0; entry < names.length; entry++) {
        cell[entry] = [names[entry], values[entry]];
      }
      return cell;
    };
  }
  if ('map_element' in expression) {
    const source = compile(expression.map_element.source);
    const lookup = compile(expression.map_element.lookup);
    const { missing } = expression.map_element;
    return (row) => {
      const entries = listCell(source(row)) as ArrayLike<readonly [unknown, unknown]>;
      const key = lookup(row);
      for (let entry = 0; entry < entries.length; entry++) {
        const pair = entries[entry]!;
        if (pair[0] === key) {
          return pair[1] as InMemoryScalar;
        }
      }
      return missing;
    };
  }
  if ('json_document' in expression) {
    const source = compile(expression.json_document.source);
    return (row) => {
      const text = source(row);
      return text === null ? null : { root: parseJSONDocument(String(text)) };
    };
  }
  if ('json_text' in expression) {
    const document = compile(expression.json_text.document);
    const { unquote, numbers } = expression.json_text;
    const find = compileJSONPath(expression.json_text.path, parameter);
    const formatDouble = (value: number) => formatNumber(value, numbers);
    return (row) => {
      const node = find(jsonRoot(document(row)), row);
      return node === undefined ? null : jsonNodeText(node, unquote, formatDouble);
    };
  }
  if ('json_exists' in expression) {
    const document = compile(expression.json_exists.document);
    const find = compileJSONPath(expression.json_exists.path, parameter);
    return (row) => {
      const cell = document(row);
      return cell === null ? null : find(jsonRoot(cell), row) !== undefined;
    };
  }
  if ('json_length' in expression) {
    const document = compile(expression.json_length.document);
    const find = compileJSONPath(expression.json_length.path, parameter);
    return (row) => jsonNodeLength(find(jsonRoot(document(row)), row));
  }
  if ('json_integer' in expression) {
    const document = compile(expression.json_integer.document);
    const { doubles, strings } = expression.json_integer;
    const find = compileJSONPath(expression.json_integer.path, parameter);
    return (row) => jsonNodeInteger(find(jsonRoot(document(row)), row), doubles, strings);
  }
  if ('json_array_text' in expression) {
    const document = compile(expression.json_array_text.document);
    const { unquote, numbers } = expression.json_array_text;
    const find = compileJSONPath(expression.json_array_text.path, parameter);
    const nullElement = expression.json_array_text.null_element;
    const formatDouble = (value: number) => formatNumber(value, numbers);
    return (row) => {
      const node = find(jsonRoot(document(row)), row);
      return Array.isArray(node)
        ? node.map((item) => jsonNodeText(item, unquote, formatDouble) ?? nullElement)
        : null;
    };
  }
  if ('json_boolean' in expression) {
    const document = compile(expression.json_boolean.document);
    const { integers } = expression.json_boolean;
    const find = compileJSONPath(expression.json_boolean.path, parameter);
    return (row) => jsonNodeBoolean(find(jsonRoot(document(row)), row), integers);
  }
  if ('not' in expression) {
    const operand = compile(expression.not.expression);
    return (row) => {
      const value = operand(row);
      return value === null ? null : !value;
    };
  }
  if ('and' in expression || 'or' in expression) {
    const conjunction = 'and' in expression;
    const operands = 'and' in expression ? expression.and : expression.or;
    const left = compile(operands.left);
    const right = compile(operands.right);
    return (row) => {
      const a = left(row);
      const b = right(row);
      if (conjunction) {
        return a === false || b === false ? false : a === null || b === null ? null : true;
      }
      return a === true || b === true ? true : a === null || b === null ? null : false;
    };
  }
  return compileCompare(expression.compare, compile);
}

/**
 * The code that selects the node at `path` under a document root. A path of
 * string constants selects with its keys. A path with an execution parameter
 * reads each key through `parameter` once per row.
 */
function compileJSONPath<Row>(
  path: readonly InMemoryExecutionValue[],
  parameter: (index: number) => Evaluate<Row>,
): (root: JSONNode | undefined, row: Row) => JSONNode | undefined {
  const keys: string[] = [];
  for (const key of path) {
    if (!('literal' in key) || typeof key.literal.value !== 'string') {
      return readingJSONPath(path.map((key) => executionValue(key, parameter)));
    }
    keys.push(key.literal.value);
  }
  return (root) => findJSONNode(root, keys);
}

/** The code that selects the node under a document root whose key at each step `keys` reads for the row. */
function readingJSONPath<Row>(
  keys: readonly Evaluate<Row>[],
): (root: JSONNode | undefined, row: Row) => JSONNode | undefined {
  return (root, row) => {
    let node = root;
    for (let step = 0; step < keys.length && node !== undefined; step++) {
      node = jsonMember(node, keys[step]!(row));
    }
    return node;
  };
}

/** The code that reads `value`: its constant, or its execution parameter through `parameter`. */
function executionValue<Row>(
  value: InMemoryExecutionValue,
  parameter: (index: number) => Evaluate<Row>,
): Evaluate<Row> {
  if ('parameter' in value) {
    return parameter(value.parameter.index);
  }
  const constant = value.literal.value;
  return () => constant;
}

/** The code of a `list_slice` whose offset is the constant `offset`. */
function slicingAt<Row>(source: Evaluate<Row>, offset: number): Evaluate<Row> {
  return (row) => {
    const value = source(row);
    return value === null ? null : sliceList(listCell(value), offset);
  };
}

/** The code of a `list_slice` whose offset `offset` reads for each row. */
function slicingFrom<Row>(source: Evaluate<Row>, offset: Evaluate<Row>): Evaluate<Row> {
  return (row) => {
    const value = source(row);
    return value === null ? null : sliceList(listCell(value), Number(offset(row)));
  };
}

/** The elements of `items` from `offset` on, as the `list_slice` instruction counts. */
function sliceList(items: ArrayLike<unknown>, offset: number): unknown[] {
  if (offset === 0) {
    return [];
  }
  const elements = Array.from(items);
  return offset > 0
    ? elements.slice(offset - 1)
    : elements.slice(Math.max(elements.length + offset, 0));
}

/** The code of a `compare` instruction, created outside the instruction compiler's scope. */
function compileCompare<Row>(
  node: Extract<InMemoryExpression<number>, { compare: unknown }>['compare'],
  compile: (expression: InMemoryExpression<number>) => Evaluate<Row>,
): Evaluate<Row> {
  const { operator, strings } = node;
  const left = compile(node.left);
  const right = compile(node.right);
  return (row) => {
    const a = left(row);
    const b = right(row);
    if (a === null || b === null) {
      return operator === 'not_distinct' ? a === b : null;
    }
    // Relational comparison preserves mixed bigint/number precision and NaN behavior.
    const equal = equalScalars(a, b);
    if (operator === 'equal' || operator === 'not_distinct') {
      return equal;
    }
    if (operator === 'not_equal') {
      return !equal;
    }
    let less: boolean;
    let greater: boolean;
    if (strings === 'utf8' && typeof a === 'string' && typeof b === 'string') {
      const order = compareUTF8(a, b);
      less = order < 0;
      greater = order > 0;
    } else {
      less = a < b;
      greater = a > b;
    }
    switch (operator) {
      case 'less_than':
        return less;
      case 'less_than_or_equal':
        return less || equal;
      case 'greater_than':
        return greater;
      case 'greater_than_or_equal':
        return greater || equal;
    }
  };
}

/** A double as text: `String(number)` with the style's exponent and special-value spellings. */
export function formatNumber(value: number, style: NumberTextStyle): string {
  if (Number.isNaN(value)) {
    return style.nan;
  }
  if (value === Infinity) {
    return style.infinity;
  }
  if (value === -Infinity) {
    return `-${style.infinity}`;
  }
  if (Object.is(value, -0)) {
    return style.negative_zero;
  }
  const text = String(value);
  return style.exponent_plus ? text : text.replace('e+', 'e');
}

/**
 * The non-NULL item values of an `in` instruction, by {@link memberKey}, and
 * whether an item is NULL.
 */
interface InMemoryMembers {
  readonly keys: ReadonlySet<InMemoryScalar>;
  readonly hasNull: boolean;
}

/**
 * The membership key of a value: a safe integer `number` is the `bigint` of
 * the same value, so an integer matches across widths. An integer outside
 * the operand's type matches no value of the type.
 */
function memberKey(value: InMemoryScalar): InMemoryScalar {
  return typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value;
}

function inMemoryMembers(values: ArrayLike<InMemoryScalar>): InMemoryMembers {
  const keys = new Set<InMemoryScalar>();
  let hasNull = false;
  for (let index = 0; index < values.length; index++) {
    const value = values[index]!;
    if (value === null) {
      hasNull = true;
    } else {
      keys.add(memberKey(value));
    }
  }
  return { keys, hasNull };
}

/** Computes the members of the items that `readers` read. */
function readingMembers<Row>(readers: readonly Evaluate<Row>[]): (row: Row) => InMemoryMembers {
  return (row) => {
    const values = new Array<InMemoryScalar>(readers.length);
    for (let index = 0; index < readers.length; index++) {
      values[index] = readers[index]!(row);
    }
    return inMemoryMembers(values);
  };
}

/** The result of `in` for `value`, with the dialect's NULL semantics. */
function membership(
  value: InMemoryScalar,
  members: InMemoryMembers,
  nulls: 'unknown' | 'propagate' | 'equal',
  negated: boolean,
): boolean | null {
  if (value === null && nulls !== 'equal') {
    return null;
  }
  const { hasNull } = members;
  const match = value === null ? nulls === 'equal' && hasNull : members.keys.has(memberKey(value));
  if (!match && nulls === 'unknown' && (value === null || hasNull)) {
    return null;
  }
  return negated ? !match : match;
}

/** The code of an `in` instruction whose items are constants of the statement. */
function compileMembership<Row>(
  operand: Evaluate<Row>,
  members: InMemoryMembers,
  nulls: 'unknown' | 'propagate' | 'equal',
  negated: boolean,
): Evaluate<Row> {
  return (row) => membership(operand(row), members, nulls, negated);
}

/** The code of an `in` instruction whose members `members` reads for the execution. */
function compileExecutionMembership<Row>(
  operand: Evaluate<Row>,
  members: (row: Row) => InMemoryMembers,
  nulls: 'unknown' | 'propagate' | 'equal',
  negated: boolean,
): Evaluate<Row> {
  return (row) => membership(operand(row), members(row), nulls, negated);
}

/** SQL equality for supported non-null primitives without bigint precision loss. */
function equalScalars(a: InMemoryScalar, b: InMemoryScalar): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      ((typeof a === 'bigint' && typeof b === 'number') ||
        (typeof a === 'number' && typeof b === 'bigint')) &&
      a <= b &&
      a >= b)
  );
}

/**
 * The conversion of an element to the list's declared element type: the
 * elements of `array(a, b)` and of the arrays `arrayConcat` joins may be
 * narrower or 64-bit integers where the common type is a double.
 */
function listElementCoercion(type: InMemoryValueType): (element: unknown) => unknown {
  const element = 'list' in type.value ? type.value.list.element.value : undefined;
  if (element === undefined || 'float' in element) {
    return (value) => (value === null ? null : Number(value));
  }
  if ('integer' in element) {
    return element.integer.bits === 64
      ? (value) => (value === null ? null : BigInt(value as number | bigint))
      : (value) => (value === null ? null : Number(value));
  }
  return (value) => value;
}

/** A list or map cell as the planner typed it; a scalar here is a planner bug. */
export function listCell(value: InMemoryScalar): ArrayLike<unknown> {
  if (typeof value === 'object' && value !== null && 'length' in value) {
    return value;
  }
  throw new TypeError(`expected a list cell, got ${typeof value}`);
}

/**
 * Returns the root of a `json_document` cell, or `undefined` for a NULL cell
 * or invalid document. Any other cell indicates a planner bug.
 */
function jsonRoot(cell: InMemoryScalar): JSONNode | undefined {
  if (cell === null) {
    return undefined;
  }
  if (typeof cell === 'object' && 'root' in cell) {
    return cell.root as JSONNode | undefined;
  }
  throw new TypeError(`expected a JSON document cell, got ${typeof cell}`);
}
