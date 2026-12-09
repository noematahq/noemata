import type { ExpressionBindingKind } from '../level_frames.ts';
import {
  COLUMN_READS,
  NO_WITH_NAMES,
  unqualifiedName,
  type NameReads,
  type UntypedWithNames,
} from '../plan/untyped_plan.ts';
import { remote, type Result } from '../plan/plan_result.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import type { StatementReader } from './statement_reader.ts';

/**
 * The names one part of a select binds for the expressions read in it, and
 * the scope around the select. The clauses of a select read its aliases and
 * its `WITH` scalars; its `FROM` relations read only the scalars, so the
 * queries nested in them have the select's `'sources'` scope around them.
 */
export class SelectScope {
  readonly parent: SelectScope | null;
  readonly #reader: StatementReader;
  readonly #select: Cursor;
  readonly #clauses: boolean;
  #aliases: string[] | null = null;
  /** The aliased select item of each of {@link #aliases}. */
  #aliased: Cursor[] | null = null;
  #scalars: string[] | null = null;
  /** The `WITH` entry of each of {@link #scalars}. */
  #entries: Cursor[] | null = null;

  constructor(
    reader: StatementReader,
    select: Cursor,
    part: 'clauses' | 'sources',
    parent: SelectScope | null,
  ) {
    this.#reader = reader;
    this.#select = select;
    this.#clauses = part === 'clauses';
    this.parent = parent;
  }

  /** The names of the select's scalar `WITH` entries, in written order. */
  get scalars(): readonly string[] {
    if (this.#scalars === null) {
      const reader = this.#reader;
      const names: string[] = [];
      const entries: Cursor[] = [];
      const list = reader.withEntries(this.#select);
      for (let index = 0, length = reader.length(list); index < length; index++) {
        const entry = reader.element(list, index);
        const name = reader.withScalarName(entry);
        if (name !== undefined) {
          names.push(name);
          entries.push(entry);
        }
      }
      this.#scalars = names;
      this.#entries = entries;
    }
    return this.#scalars;
  }

  /** The `WITH` entry that binds the scalar `name`, or `NO_CURSOR`. A name bound twice answers its first entry. */
  scalar(name: string): Cursor {
    const index = this.scalars.indexOf(name);
    return index === -1 ? NO_CURSOR : this.#entries![index]!;
  }

  /** The aliased select item that binds `name` in the select's clauses, or `NO_CURSOR`. */
  alias(name: string): Cursor {
    if (!this.#clauses) {
      return NO_CURSOR;
    }
    if (this.#aliases === null) {
      const reader = this.#reader;
      const names: string[] = [];
      const items: Cursor[] = [];
      const list = reader.items(this.#select);
      for (let index = 0, length = reader.length(list); index < length; index++) {
        const item = reader.element(list, index);
        const alias = reader.itemForm(item) === 'expression' ? reader.itemAlias(item) : undefined;
        if (alias !== undefined) {
          names.push(alias);
          items.push(item);
        }
      }
      this.#aliases = names;
      this.#aliased = items;
    }
    const index = this.#aliases.indexOf(name);
    return index === -1 ? NO_CURSOR : this.#aliased![index]!;
  }
}

/**
 * A scalar WITH binding a name reads. With `column_first`, it is a binding
 * of an enclosing select, and a source column with its name is read instead.
 */
export interface ScalarWithBinding {
  readonly name: string;
  readonly entry: Cursor;
  readonly column_first: boolean;
}

/**
 * What an identifier read in a select's clause answers: a scalar WITH
 * binding, whose body the planner plans, or the {@link NameReads} of a
 * source column.
 */
export type NameAnswer = { binding: ScalarWithBinding } | { reads: NameReads };

/** The answer of a name that reads a source column that no alias answers. */
const COLUMN: NameAnswer = { reads: COLUMN_READS };

/**
 * What an identifier with the name `identifier` (`StatementReader.identifier`)
 * reads in `scope`, from the bindings in
 * the order of the dialect's scoping rules:
 * - an aliased select item `x AS x` reads `x` itself, so the bindings it
 *   shadows answer instead;
 * - the alias of `hidden`, the aliased select item whose expression is
 *   planned, reads the source column;
 * - any other alias reads the column it shadows, which must be the column
 *   the alias projects;
 * - a scalar WITH binding of the select reads its body;
 * - a scalar WITH binding of an enclosing select reads its body under
 *   `scalarWith: 'nested'` when no source column has its name, and the
 *   column otherwise.
 * A qualified name reads a column.
 */
export function answerName(
  reader: StatementReader,
  identifier: string | readonly string[],
  scope: SelectScope | null,
  hidden: Cursor,
): NameAnswer {
  const name = unqualifiedName(identifier);
  if (name === undefined) {
    return COLUMN;
  }
  const { scoping } = reader;
  for (let frame = scope; frame !== null; frame = frame.parent) {
    const kinds: readonly ExpressionBindingKind[] =
      frame === scope ? scoping.expression : scoping.enclosingExpression;
    for (let index = 0; index < kinds.length; index++) {
      if (kinds[index] === 'alias') {
        const item = frame.alias(name);
        if (item === NO_CURSOR || readsItself(reader, item)) {
          continue;
        }
        if (item === hidden) {
          return COLUMN;
        }
        const projected = reader.itemExpression(item);
        return {
          reads: {
            shadowed: {
              projects:
                reader.expressionForm(projected) === 'identifier'
                  ? reader.identifier(projected)
                  : null,
            },
          },
        };
      }
      const entry = frame.scalar(name);
      if (entry === NO_CURSOR) {
        continue;
      }
      const enclosing = frame !== scope;
      return enclosing && reader.scalarWith !== 'nested'
        ? COLUMN
        : { binding: { name, entry, column_first: enclosing } };
    }
  }
  return COLUMN;
}

/**
 * The aliased select item that is the first binding of the unqualified
 * identifier `expression` read in `scope`, or `NO_CURSOR` when the first
 * binding is not an alias.
 */
export function answeringAlias(
  reader: StatementReader,
  expression: Cursor,
  scope: SelectScope,
): Cursor {
  const name = unqualifiedName(reader.identifier(expression));
  if (name === undefined) {
    return NO_CURSOR;
  }
  const { scoping } = reader;
  for (let frame: SelectScope | null = scope; frame !== null; frame = frame.parent) {
    const kinds = frame === scope ? scoping.expression : scoping.enclosingExpression;
    for (let index = 0; index < kinds.length; index++) {
      if (kinds[index] === 'alias') {
        const item = frame.alias(name);
        if (item !== NO_CURSOR) {
          return item;
        }
      } else if (frame.scalar(name) !== NO_CURSOR) {
        return NO_CURSOR;
      }
    }
  }
  return NO_CURSOR;
}

/** Whether the aliased select item `item` is `x AS x`, which reads `x` itself. */
export function readsItself(reader: StatementReader, item: Cursor): boolean {
  const expression = reader.itemExpression(item);
  return (
    reader.expressionForm(expression) === 'identifier' &&
    unqualifiedName(reader.identifier(expression)) === reader.itemAlias(item)
  );
}

/**
 * The scalar WITH names the clauses of the select of `clauses` read (see
 * {@link UntypedWithNames}): its own bindings, and under `scalarWith:
 * 'nested'` the enclosing bindings whose names, looked up where the clauses
 * read them, answer the enclosing binding.
 */
export function withNames(reader: StatementReader, clauses: SelectScope): UntypedWithNames {
  const declared = clauses.scalars;
  const enclosing: string[] = [];
  if (reader.scalarWith === 'nested') {
    for (let frame = clauses.parent; frame !== null; frame = frame.parent) {
      for (const name of frame.scalars) {
        if (answersEnclosing(reader, name, clauses)) {
          enclosing.push(name);
        }
      }
    }
  }
  return declared.length === 0 && enclosing.length === 0
    ? NO_WITH_NAMES
    : { declared: [...declared], enclosing };
}

/** Whether `name`, read in the clauses of `scope`, answers a scalar WITH binding of an enclosing select. */
function answersEnclosing(reader: StatementReader, name: string, scope: SelectScope): boolean {
  const { scoping } = reader;
  for (let frame: SelectScope | null = scope; frame !== null; frame = frame.parent) {
    const kinds = frame === scope ? scoping.expression : scoping.enclosingExpression;
    for (let index = 0; index < kinds.length; index++) {
      if (kinds[index] === 'alias') {
        const item = frame.alias(name);
        if (item !== NO_CURSOR && !readsItself(reader, item)) {
          return false;
        }
      } else if (frame.scalar(name) !== NO_CURSOR) {
        return frame !== scope;
      }
    }
  }
  return false;
}

/**
 * The remote reason for an identifier with more than two parts, which no
 * source column answers in memory, or `undefined` for any other identifier.
 */
export function nestedPathRefusal(
  identifier: string | readonly string[],
): Result<never> | undefined {
  return typeof identifier !== 'string' && identifier.length > 2
    ? remote(
        'nested_column_path',
        `a nested column path "${identifier.join('.')}" is not supported in memory`,
      )
    : undefined;
}
