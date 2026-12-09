import { AST_SHAPES } from '../../artifacts/ast_tags.ts';

/** Thrown when the printer reads a record whose tag has no meaning in the position of the record. */
export class UnknownASTTagError extends Error {
  readonly tag: number;

  /** `position` names what the printer reads at the record, such as `an expression`. */
  constructor(tag: number, position: string) {
    const shape = AST_SHAPES[tag];
    super(
      shape === null || shape === undefined
        ? `A record of tag ${tag} is not ${position}.`
        : `A ${shape.name} record is not ${position}.`,
    );
    this.name = 'UnknownASTTagError';
    this.tag = tag;
  }

  static is(error: unknown): error is UnknownASTTagError {
    return error instanceof UnknownASTTagError;
  }
}

/**
 * Thrown when the printer reads a parameter record that prints as a literal
 * and the statement holds no value of a kind that prints at its position: a
 * statement that was sent without its parameter values cannot be printed.
 */
export class ASTLiteralValueError extends Error {
  readonly position: number;

  constructor(position: number, type: string) {
    super(
      `Position ${position} of the statement's parameter list holds no value that prints as a ${type} literal.`,
    );
    this.name = 'ASTLiteralValueError';
    this.position = position;
  }

  static is(error: unknown): error is ASTLiteralValueError {
    return error instanceof ASTLiteralValueError;
  }
}

/**
 * Thrown when the printer reads a field that the shape of its record
 * requires and the record does not hold it, or the hole in the field reads
 * an absent argument.
 */
export class AbsentASTFieldError extends Error {
  readonly tag: number;
  readonly field: number;

  constructor(tag: number, field: number) {
    const shape = AST_SHAPES[tag];
    super(
      shape === null || shape === undefined
        ? `A record of tag ${tag} holds no field ${field}, which the printer requires.`
        : `A ${shape.name} record holds no ${shape.fields[field] ?? `field ${field}`}, which the printer requires.`,
    );
    this.name = 'AbsentASTFieldError';
    this.tag = tag;
    this.field = field;
  }

  static is(error: unknown): error is AbsentASTFieldError {
    return error instanceof AbsentASTFieldError;
  }
}
