import type { InMemoryExpression } from './query_plan.ts';

/** Effects exclude resource exhaustion and invalid plans; every admitted instruction is deterministic. */
export interface InMemoryExpressionAnalysis {
  rowDependent: boolean;
  mayThrow: boolean;
  volatile: boolean;
}

/** Analyze each instruction object once per analyzer, independently of dialect function names. */
export function createInMemoryExpressionAnalyzer<C>(): (
  expression: InMemoryExpression<C>,
) => InMemoryExpressionAnalysis {
  const analyses = new WeakMap<InMemoryExpression<C>, InMemoryExpressionAnalysis>();
  function analyze(expression: InMemoryExpression<C>): InMemoryExpressionAnalysis {
    const cached = analyses.get(expression);
    if (cached !== undefined) {
      return cached;
    }
    const result = analyzeInstruction(expression, analyzeChild, analyze);
    analyses.set(expression, result);
    return result;
  }
  return analyze;
}

function analyzeChild<C>(
  child: InMemoryExpression<C>,
  analyze: (expression: InMemoryExpression<C>) => InMemoryExpressionAnalysis,
): InMemoryExpressionAnalysis {
  return analyze(child);
}

/** Subexpressions whose effects are known, and their effects at the same index. */
export interface KnownEffects<C = string> {
  readonly expressions: readonly InMemoryExpression<C>[];
  readonly effects: readonly InMemoryExpressionAnalysis[];
}

/**
 * The effects of `expression`, which reads each subexpression in
 * `known.expressions` with the effects `known.effects` gives it. A typer
 * that knows the effects of each operand it typed analyzes only the
 * instructions a rule built around them.
 */
export function analyzeAround<C>(
  expression: InMemoryExpression<C>,
  known: KnownEffects<C>,
): InMemoryExpressionAnalysis {
  const index = known.expressions.indexOf(expression);
  return index === -1
    ? analyzeInstruction(expression, analyzeAround, known)
    : known.effects[index]!;
}

function analyzeInstruction<C, S>(
  expression: InMemoryExpression<C>,
  analyze: (expression: InMemoryExpression<C>, state: S) => InMemoryExpressionAnalysis,
  state: S,
): InMemoryExpressionAnalysis {
  if ('column' in expression) {
    return { rowDependent: true, mayThrow: false, volatile: false };
  }
  if ('literal' in expression || 'parameter' in expression) {
    return { rowDependent: false, mayThrow: false, volatile: false };
  }
  let children: readonly InMemoryExpression<C>[];
  let mayThrow = false;
  let volatile = false;
  if ('fragment' in expression) {
    // The body reads nothing but its arguments.
    children = expression.fragment.arguments;
    mayThrow = expression.fragment.code.mayThrow;
    volatile = expression.fragment.code.volatile;
  } else if ('cast' in expression) {
    children = [expression.cast.expression];
    const target = expression.cast.type.value;
    const source = expression.cast.source_type.value;
    // Non-null scalar conversion can fail only when the target is a 64-bit integer.
    mayThrow =
      (expression.cast.nulls === 'reject' && expression.cast.source_type.nullable) ||
      ('integer' in target &&
        target.integer.bits === 64 &&
        !('integer' in source || 'boolean' in source || 'null' in source));
  } else if ('duration_shift' in expression) {
    children = [expression.duration_shift.expression];
    mayThrow = true;
  } else if ('calendar_shift' in expression) {
    children = [expression.calendar_shift.expression];
  } else if ('modulo' in expression) {
    children = [expression.modulo.left, expression.modulo.right];
    mayThrow = 'integer' in expression.modulo.type.value;
  } else if ('iso_timestamp' in expression) {
    children = [expression.iso_timestamp.expression];
    mayThrow = true;
  } else if ('epoch_millis' in expression) {
    children = [expression.epoch_millis.expression];
    mayThrow = true;
  } else if ('in' in expression) {
    children = [expression.in.expression, ...expression.in.items];
  } else if ('coalesce' in expression) {
    children = expression.coalesce.expressions;
  } else if ('add' in expression) {
    children = [expression.add.left, expression.add.right];
  } else if ('subtract' in expression) {
    children = [expression.subtract.left, expression.subtract.right];
  } else if ('multiply' in expression) {
    children = [expression.multiply.left, expression.multiply.right];
  } else if ('divide' in expression) {
    children = [expression.divide.left, expression.divide.right];
    mayThrow = 'integer' in expression.divide.type.value;
  } else if ('to_string' in expression) {
    children = [expression.to_string.expression];
  } else if ('abs' in expression) {
    children = [expression.abs.expression];
  } else if ('replace_all' in expression) {
    const { source, needle, replacement } = expression.replace_all;
    children = [source, needle, replacement];
  } else if ('starts_with' in expression) {
    children = [expression.starts_with.source, expression.starts_with.prefix];
  } else if ('truth' in expression) {
    children = [expression.truth.expression];
  } else if ('case' in expression) {
    children = [
      ...(expression.case.operand === null ? [] : [expression.case.operand]),
      ...expression.case.branches.flatMap(({ when, then }) => [when, then]),
      expression.case.otherwise,
    ];
  } else if ('and' in expression) {
    children = [expression.and.left, expression.and.right];
  } else if ('or' in expression) {
    children = [expression.or.left, expression.or.right];
  } else if ('not' in expression) {
    children = [expression.not.expression];
  } else if ('is_null' in expression) {
    children = [expression.is_null.expression];
  } else if ('from_epoch_millis' in expression) {
    children = [expression.from_epoch_millis.expression];
  } else if ('concat' in expression) {
    children = expression.concat.arguments;
  } else if ('sha256_hex' in expression) {
    children = [expression.sha256_hex.expression];
  } else if ('encode_route_segment' in expression) {
    children = [expression.encode_route_segment.expression];
  } else if ('list' in expression) {
    children = expression.list.elements;
    mayThrow = true;
  } else if ('list_concat' in expression) {
    children = expression.list_concat.arrays;
    mayThrow = true;
  } else if ('list_slice' in expression) {
    children = [expression.list_slice.source];
  } else if ('list_has' in expression) {
    children = [expression.list_has.source, expression.list_has.needle];
  } else if ('map' in expression) {
    children = expression.map.arguments;
  } else if ('map_from_arrays' in expression) {
    children = [expression.map_from_arrays.keys, expression.map_from_arrays.items];
    // Arrays of different lengths raise.
    mayThrow = true;
  } else if ('map_element' in expression) {
    children = [expression.map_element.source, expression.map_element.lookup];
  } else if ('json_document' in expression) {
    children = [expression.json_document.source];
  } else if ('json_text' in expression) {
    children = [expression.json_text.document];
  } else if ('json_exists' in expression) {
    children = [expression.json_exists.document];
  } else if ('json_length' in expression) {
    children = [expression.json_length.document];
  } else if ('json_integer' in expression) {
    children = [expression.json_integer.document];
    // A string that spells NaN raises.
    mayThrow = expression.json_integer.strings === 'parse';
  } else if ('json_boolean' in expression) {
    children = [expression.json_boolean.document];
  } else if ('json_array_text' in expression) {
    children = [expression.json_array_text.document];
  } else {
    children = [expression.compare.left, expression.compare.right];
  }
  let rowDependent = false;
  for (const child of children) {
    const analysis = analyze(child, state);
    rowDependent ||= analysis.rowDependent;
    mayThrow ||= analysis.mayThrow;
    volatile ||= analysis.volatile;
  }
  return { rowDependent, mayThrow, volatile };
}
