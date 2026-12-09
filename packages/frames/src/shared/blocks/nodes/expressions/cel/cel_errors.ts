/**
 * Categorized errors raised by the CEL pipeline. Every error includes
 * the expression string that produced it (when available) so user-
 * facing surfaces can quote the offending CEL alongside the message.
 */

export class CELSyntaxError extends Error {
  readonly expression: string;
  constructor(expression: string, message: string, options?: { cause?: unknown }) {
    super(`CEL syntax error in \`${expression}\`: ${message}`, options);
    this.name = 'CELSyntaxError';
    this.expression = expression;
  }

  static is(error: unknown): error is CELSyntaxError {
    return error instanceof this;
  }
}

/**
 * An identifier is referenced that doesn't exist as a column on the
 * source, isn't bound in the surrounding context, and isn't a CEL
 * built-in.
 */
export class CELUnknownIdentifierError extends Error {
  readonly expression: string;
  readonly identifier: string;
  constructor(expression: string, identifier: string, hint?: string) {
    super(
      `CEL identifier "${identifier}" is not defined in \`${expression}\`` +
        (hint ? ` — ${hint}` : ''),
    );
    this.name = 'CELUnknownIdentifierError';
    this.expression = expression;
    this.identifier = identifier;
  }

  static is(error: unknown): error is CELUnknownIdentifierError {
    return error instanceof this;
  }
}

/**
 * A function is called that isn't in the curated stdlib (or is called
 * with the wrong arity).
 */
export class CELUnknownFunctionError extends Error {
  readonly expression: string;
  readonly functionName: string;
  constructor(expression: string, functionName: string, hint?: string) {
    super(
      `CEL function "${functionName}" is not in the curated stdlib in \`${expression}\`` +
        (hint ? ` — ${hint}` : ''),
    );
    this.name = 'CELUnknownFunctionError';
    this.expression = expression;
    this.functionName = functionName;
  }

  static is(error: unknown): error is CELUnknownFunctionError {
    return error instanceof this;
  }
}

export class CELArityError extends Error {
  readonly expression: string;
  readonly functionName: string;
  readonly expectedArity: number | readonly number[];
  readonly actualArity: number;
  constructor(
    expression: string,
    functionName: string,
    expectedArity: number | readonly number[],
    actualArity: number,
  ) {
    const expected = Array.isArray(expectedArity)
      ? expectedArity.join(' or ')
      : String(expectedArity);
    super(
      `CEL function "${functionName}" expects ${expected} argument(s), got ${actualArity}, in \`${expression}\``,
    );
    this.name = 'CELArityError';
    this.expression = expression;
    this.functionName = functionName;
    this.expectedArity = expectedArity;
    this.actualArity = actualArity;
  }

  static is(error: unknown): error is CELArityError {
    return error instanceof this;
  }
}

/**
 * Operation invoked at runtime on operand types it doesn't support
 * (e.g. `number + string`, `-"hello"`, `size(1)`). Surfaces as a
 * runtime error since static type-checking of arbitrary CEL is out
 * of scope today.
 */
export class CELTypeError extends Error {
  readonly expression?: string;
  readonly operation: string;
  readonly operandTypes: readonly string[];
  constructor(operation: string, operandTypes: readonly string[], expression?: string) {
    super(
      `CEL type error: \`${operation}\` does not support operand types [${operandTypes.join(', ')}]` +
        (expression ? ` in \`${expression}\`` : ''),
    );
    this.name = 'CELTypeError';
    this.operation = operation;
    this.operandTypes = operandTypes;
    this.expression = expression;
  }

  static is(error: unknown): error is CELTypeError {
    return error instanceof this;
  }
}

/**
 * An aggregate function (`mean`, …) is used illegally. Currently this is
 * nesting one aggregate inside another (e.g. `mean(mean(x))`), which has
 * no meaning for a single-pass column fold. Wrong arity surfaces as a
 * {@link CELArityError}; a statically non-numeric argument surfaces as a
 * {@link CELTypeError}.
 */
export class CELAggregateError extends Error {
  readonly expression: string;
  readonly aggregateName: string;
  constructor(expression: string, aggregateName: string, hint?: string) {
    super(
      `CEL aggregate "${aggregateName}" cannot be used here in \`${expression}\`` +
        (hint ? ` — ${hint}` : ''),
    );
    this.name = 'CELAggregateError';
    this.expression = expression;
    this.aggregateName = aggregateName;
  }

  static is(error: unknown): error is CELAggregateError {
    return error instanceof this;
  }
}
