import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTReader } from '@noemata/sql/ast/ast_reader.ts';
import {
  AST_LIST_KIND,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_RECORD,
  AST_STRING,
  astKind,
  astPayload,
  astWord,
} from '@noemata/sql/ast/ast_words.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type { SQLPlaceholder } from '@noemata/sql/placeholders.ts';
import {
  AFTER,
  ALIASED,
  APPLY,
  ARRAY,
  ARRAY_JOIN,
  AST_TAG,
  type AST_FAMILIES,
  type AST_ROOTS,
  BETWEEN,
  BOOL,
  CALL,
  CASE,
  CASE_BRANCH,
  CAST,
  COLUMNS,
  CTE,
  CUBE,
  DERIVED,
  EXCEPT,
  EXPRESSION,
  EXTRACT,
  FOLLOWING,
  GROUPING_SETS,
  IDENTIFIER,
  INTERPOLATION,
  INTERVAL,
  INTO_OUTFILE,
  INTO_OUTFILE_COMPRESSION,
  ITEMS,
  JOIN,
  LAMBDA,
  LIMIT_BOUND,
  MAP,
  MAP_ENTRY,
  NAMED_WINDOW,
  NAMES,
  NUMBER,
  ORDER_BY_ALL,
  PARAM,
  PATTERN,
  PRECEDING,
  QUERY_PARAMETER,
  RAW,
  RAW_PLACEHOLDER,
  REPLACE,
  REPLACE_ITEMS,
  ROLLUP,
  ROWS,
  SCALAR,
  SELECT,
  SELECT_DISTINCT,
  SELECT_FORMAT,
  SELECT_LIMIT_BY,
  SET_OPERAND,
  SET_OPERATION,
  SETTING,
  SORT,
  SORT_FILL,
  STAR,
  STAR_MATCHER,
  STRING,
  SUBQUERY,
  TABLE,
  TABLE_FUNCTION,
  TABLE_SAMPLE,
  TUPLE,
  UNTIL,
  WINDOW_FRAME,
  WINDOW_SPEC,
  WITH_CLAUSE,
} from '../../artifacts/ast_tags.ts';
import { parameterName } from './ast_parameters.ts';
import { LoweringError } from './lowering_error.ts';
import {
  ADDITIVE_PRIORITY,
  BETWEEN_PRIORITY,
  CONDITIONAL_PRIORITY,
  LAMBDA_PRIORITY,
  MERGEABLE_FUNCTIONS,
  POSTFIX_PRIORITY,
  binaryOperator,
  infixOperandPriority,
  prefixOperatorText,
  unaryOperator,
} from './operators.ts';
import {
  AbsentASTFieldError,
  ASTLiteralValueError,
  UnknownASTTagError,
} from './print_ast_errors.ts';
import {
  BARE_QUERY_ARGUMENTS,
  functionNameText,
  limitCountText,
  NO_PLACEHOLDERS,
  PLACEHOLDER_MARK_END,
  PLACEHOLDER_MARK_START,
  LEVEL_MARK_END,
  LEVEL_MARK_START,
  type PlaceholderMarking,
} from './print_marks.ts';
import { printIdentifierPart, quoteIdentifierIfNeeded, quoteString, stringValue } from './text.ts';

/**
 * Prints AST fragments as ClickHouse SQL. The printer reads the fragment in
 * place through `ASTReader` and builds no object tree. Parentheses follow
 * from the priority of each operand on ClickHouse's scale (`operators.ts`).
 *
 * A parameter record prints as `{qpN:Type}`, where `N` is its position in
 * the statement's parameter list. A named parameter of parsed text prints
 * under the `qpN` name of its position when a composition record binds its
 * name, and as written otherwise.
 *
 * A record whose tag has no meaning in its position is an
 * `UnknownASTTagError`, and a required field that is absent, or whose hole
 * reads an absent argument, is an `AbsentASTFieldError`.
 *
 * @module
 */

export interface PrintASTOptions {
  /** One clause per line, with subqueries indented, in place of one line. */
  pretty: boolean;
}

export interface PrintedAST {
  sql: string;
  /**
   * The value of each parameter that `sql` names and the statement holds a
   * value for: a `qpN` name for position `N`.
   */
  parameters: Record<string, unknown>;
  /**
   * The position in the statement's parameter list of the value of each
   * parameter that `sql` names and the statement holds a value for, by the
   * name of {@link parameters}.
   */
  positions: Record<string, number>;
  /**
   * Each placeholder of `sql` in source order, with its offsets: every
   * `{name:Type}` that a scan of `sql` finds, a query parameter in a part of
   * a name (`{db:Identifier}.t`) included. `bindStatement` reads this list
   * in place of a scan and substitutes `Identifier` placeholders from it.
   * Absent for pretty text, for text printed as written whose placeholders
   * the lexer cannot find, and for text that holds a placeholder mark
   * character.
   */
  placeholders?: readonly SQLPlaceholder[];
}

/** A marked level of printed SQL: the index of its mark record and where its query starts. */
export interface PrintedLevel {
  index: number;
  /** Offset in the SQL, in UTF-16 code units, where the level's query starts. */
  offset: number;
  kind: 'select' | 'set_operation';
}

/**
 * Prints `statement` as ClickHouse SQL. A parameter record that prints as a
 * literal (`AST_PARAMETER_FIELDS.literal`) prints as its value.
 */
export function printAST(statement: StatementAST, options: PrintASTOptions): PrintedAST {
  if (options.pretty) {
    const printer = new ASTPrinter(statement, true, null, false, false);
    return { sql: printer.root(), parameters: printer.parameters, positions: printer.positions };
  }
  const { levels: _levels, ...printed } = printMarked(statement, false, false);
  return printed;
}

/**
 * Prints `statement` on one line as the text of a plan's statement: a
 * parameter record that prints as a literal prints as the placeholder of its
 * position with its declared type, as every other parameter record does, so
 * the text does not depend on the values of the statement's parameter list.
 * A reader binds the values when it reads the text with values
 * (`bindStatement`).
 */
export function printASTText(statement: StatementAST): PrintedAST {
  const { levels: _levels, ...printed } = printMarked(statement, false, true);
  return printed;
}

/**
 * Prints `statement` on one line and reports each level that a mark record
 * wraps, in the order of the text. Text printed as written is not reported.
 */
export function printASTLevels(statement: StatementAST): PrintedAST & { levels: PrintedLevel[] } {
  return printMarked(statement, true, false);
}

/**
 * One print that marks placeholders and, with `levels`, levels; one pass
 * removes both kinds of mark. `literals` says that a parameter record that
 * prints as a literal prints as a placeholder ({@link printASTText}).
 */
function printMarked(
  statement: StatementAST,
  levels: boolean,
  literals: boolean,
): PrintedAST & { levels: PrintedLevel[] } {
  const marking: PlaceholderMarking = { count: 0, unscanned: false };
  const printer = new ASTPrinter(statement, false, marking, levels, literals);
  const marked = printer.root();
  const stripped = stripMarks(marked, marking.count, levels ? printer : null);
  if (stripped === undefined) {
    if (levels) {
      // The text holds a level mark character of its own: the levels are not reported.
      return printMarked(statement, false, literals);
    }
    // The text holds a placeholder mark character of its own: placeholders are left to a scan.
    return {
      sql: new ASTPrinter(statement, false, null, false, literals).root(),
      parameters: printer.parameters,
      positions: printer.positions,
      levels: [],
    };
  }
  const reported: PrintedLevel[] = [];
  for (const [index, offset] of stripped.offsets) {
    reported.push({ index, offset, kind: printer.levelKind(index)! });
  }
  return {
    sql: stripped.sql,
    parameters: printer.parameters,
    positions: printer.positions,
    ...(!marking.unscanned && {
      placeholders: marking.count === 0 ? NO_PLACEHOLDERS : stripped.placeholders,
    }),
    levels: reported,
  };
}

/**
 * Removes the level marks and `count` placeholder marks from `marked` in one
 * pass: the SQL, the placeholders the marks enclose, and the offset of each
 * marked level by its index. `levels` says which level marks the printer
 * wrote; a mark it did not write stays in the SQL as text of the statement
 * itself. Returns `undefined` when the marks are malformed.
 */
function stripMarks(
  marked: string,
  count: number,
  levels: ASTPrinter | null,
): { sql: string; placeholders: SQLPlaceholder[]; offsets: Map<number, number> } | undefined {
  const placeholders: SQLPlaceholder[] = [];
  const offsets = new Map<number, number>();
  let sql = '';
  let from = 0;
  const nextLevel = (at: number) => (levels === null ? -1 : marked.indexOf(LEVEL_MARK_START, at));
  let level = nextLevel(0);
  let placeholder = marked.indexOf(PLACEHOLDER_MARK_START);
  while (level !== -1 || placeholder !== -1) {
    if (level !== -1 && (placeholder === -1 || level < placeholder)) {
      const end = marked.indexOf(LEVEL_MARK_END, level + 1);
      const index = end === -1 ? '' : marked.slice(level + 1, end);
      if (/^\d+$/.test(index) && levels!.levelKind(Number(index)) === undefined) {
        // Text of the statement itself, such as a string literal's bytes.
        level = nextLevel(level + 1);
        continue;
      }
      if (!/^\d+$/.test(index) || offsets.has(Number(index))) {
        return undefined;
      }
      sql += marked.slice(from, level);
      offsets.set(Number(index), sql.length);
      from = end + 1;
      level = nextLevel(from);
      if (placeholder !== -1 && placeholder < from) {
        placeholder = marked.indexOf(PLACEHOLDER_MARK_START, from);
      }
      continue;
    }
    const end = marked.indexOf(PLACEHOLDER_MARK_END, placeholder + 1);
    const text = end === -1 ? '' : marked.slice(placeholder + 1, end);
    const colon = text.indexOf(':');
    if (
      colon < 2 ||
      text[0] !== '{' ||
      text[text.length - 1] !== '}' ||
      text.includes(PLACEHOLDER_MARK_START) ||
      text.includes(LEVEL_MARK_START)
    ) {
      return undefined;
    }
    sql += marked.slice(from, placeholder);
    placeholders.push({
      // The lexer reads the name and the type without the spaces around them.
      name: text.slice(1, colon).trim(),
      type: text.slice(colon + 1, -1).trim(),
      start: sql.length,
      end: sql.length + text.length,
    });
    sql += text;
    from = end + 1;
    placeholder = marked.indexOf(PLACEHOLDER_MARK_START, from);
    if (level !== -1 && level < from) {
      level = nextLevel(from);
    }
  }
  sql += marked.slice(from);
  return placeholders.length === count && !sql.includes(PLACEHOLDER_MARK_END)
    ? { sql, placeholders, offsets }
    : undefined;
}

/** The SQL of `fragment`, which references no other region and holds no parameter record. */
export function printASTFragment(fragment: ASTFragment, options: PrintASTOptions): string {
  return printAST({ root: fragment, regions: [fragment.region], parameters: [] }, options).sql;
}

const T = AST_TAG;
const INDENT = '    ';
const IN_FUNCTIONS: ReadonlySet<string> = new Set(['in', 'notIn', 'globalIn', 'globalNotIn']);
const LIKE_FUNCTIONS: ReadonlySet<string> = new Set(['like', 'notLike', 'ilike', 'notILike']);
const IDENTIFIER_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The declared type of a parameter record whose literal value prints as a quoted string. */
const STRING_TYPE = 'String';
/** The declared type of a parameter record whose literal value prints as a number. */
const NUMBER_TYPE = 'Float64';
/** The name of a position of a statement's parameter list; see `parameterName`. */
const POSITION_NAME = /^qp(\d+)$/;

type Families = typeof AST_FAMILIES;
/** The tags of the shapes of the family `F`. */
type FamilyTag<F extends keyof Families> = Families[F][keyof Families[F]];
/** The tags that a value of the tag table's type `T` can have. */
type TagOf<T> = T extends { family: infer F extends keyof Families }
  ? FamilyTag<F>
  : T extends { record: infer R extends number }
    ? R
    : never;
/** The tags of the records that the root of a fragment can be. */
type RootTag = TagOf<(typeof AST_ROOTS)[keyof typeof AST_ROOTS]>;
/** The tags of the records in an expression position: the expression shapes and the parameter record. */
type ExpressionTag = FamilyTag<'expression'> | typeof AST_PARAMETER;

/** The fields of the modifiers that the table, table function and derived shapes share. */
interface ModifierFields {
  readonly alias: number;
  readonly columns: number;
  readonly final: number;
  readonly sample: number;
}

/** Prints the record at `offset` of `region`, read in `environment`. */
type PrintRecord = (
  this: ASTPrinter,
  region: number,
  offset: number,
  environment: number,
) => string;

/**
 * Prints the records of one statement. A method that prints a record takes
 * the region index, the record's offset and the environment it is read in.
 */
class ASTPrinter {
  readonly parameters: Record<string, unknown> = {};
  readonly positions: Record<string, number> = {};
  readonly #statement: StatementAST;
  readonly #reader: ASTReader;
  readonly #pretty: boolean;
  /** The placeholder counts of a printer that marks placeholders, or `null` when the printer marks none. */
  readonly #marking: PlaceholderMarking | null;

  /** Whether the text marks each level that a mark record wraps. */
  readonly #marksLevels: boolean;
  /** Whether a parameter record that prints as a literal prints as a placeholder ({@link printASTText}). */
  readonly #literalPlaceholders: boolean;
  /** The index of the mark record that the value about to be printed was read through, or `-1`. */
  #mark = -1;
  /** The kind of query each marked level printed as, by mark index. */
  readonly #levelKinds: ('select' | 'set_operation' | undefined)[] = [];
  /**
   * The elements of the lists being read: three numbers for each element,
   * as `ASTReader.elements` appends them. A read appends the elements of its
   * list and removes them when it has printed them, so the storage holds the
   * lists of the records being printed and lasts as long as the printer.
   */
  readonly #elements: number[] = [];
  /**
   * The correlation names that the relations printed so far bring into the
   * `FROM` clauses of the queries being printed, generated names included.
   * A query removes the names of its own relations when it has printed.
   */
  readonly #aliases: string[] = [];

  constructor(
    statement: StatementAST,
    pretty: boolean,
    marking: PlaceholderMarking | null,
    marksLevels: boolean,
    literalPlaceholders: boolean,
  ) {
    this.#statement = statement;
    this.#reader = new ASTReader(statement.regions);
    this.#pretty = pretty;
    this.#marking = marking;
    this.#marksLevels = marksLevels;
    this.#literalPlaceholders = literalPlaceholders;
  }

  /** The kind of query the level of mark `index` printed as, or `undefined` when the text holds no mark for it. */
  levelKind(index: number): 'select' | 'set_operation' | undefined {
    return this.#levelKinds[index];
  }

  /** The text of the statement's root. */
  root(): string {
    const reader = this.#reader;
    const word = reader.root(this.#statement.root);
    if (astKind(word) !== AST_RECORD) {
      throw new LoweringError('the root of a statement is not a record');
    }
    this.#mark = -1;
    return this.node(reader.region, astPayload(word), reader.environment);
  }

  /** The text of a record that is the root of a fragment. */
  node(region: number, offset: number, environment: number): string {
    const tag = this.#reader.tag(region, offset) as RootTag | typeof AST_PARAMETER;
    switch (tag) {
      case T.select:
      case T.set_operation:
        return this.query(region, offset, environment);
      case T.table:
      case T.table_function:
      case T.derived:
      case T.join:
      case T.array_join:
        return this.relation(region, offset, environment);
      case T.sort:
        return this.sort(region, offset, environment);
      case T.cte:
      case T.scalar:
        return this.withItem(region, offset, environment);
      case T.named_window:
        return this.namedWindow(region, offset, environment);
      case T.name:
        return this.identifier(region, offset, environment);
      case T.expression:
        return this.#expression(region, offset, environment, EXPRESSION.value);
      case T.rollup:
        return `ROLLUP(${this.#requiredList(region, offset, environment, ROLLUP.value, this.expression).join(', ')})`;
      case T.cube:
        return `CUBE(${this.#requiredList(region, offset, environment, CUBE.value, this.expression).join(', ')})`;
      case T.grouping_sets:
        return `GROUPING SETS (${this.#requiredList(region, offset, environment, GROUPING_SETS.value, this.groupingSet).join(', ')})`;
      default:
        tag satisfies ExpressionTag;
        return this.expression(region, offset, environment);
    }
  }

  /** The text of the record in field `field`, printed with `print`, or `undefined` when the field is absent. */
  #field(
    region: number,
    offset: number,
    environment: number,
    field: number,
    print: PrintRecord,
  ): string | undefined {
    const reader = this.#reader;
    const word = reader.value(region, offset, environment, field);
    if (word === 0) {
      return undefined;
    }
    this.#mark = reader.mark;
    return print.call(this, reader.region, astPayload(word), reader.environment);
  }

  /** The error for the required field `field` of the record at `offset`, which is absent. */
  #absent(region: number, offset: number, field: number): AbsentASTFieldError {
    return new AbsentASTFieldError(this.#reader.tag(region, offset), field);
  }

  /** The text of the record in the required field `field`, printed with `print`. */
  #required(
    region: number,
    offset: number,
    environment: number,
    field: number,
    print: PrintRecord,
  ): string {
    const text = this.#field(region, offset, environment, field, print);
    if (text === undefined) {
      throw this.#absent(region, offset, field);
    }
    return text;
  }

  /** The text of the expression in the required field `field`. */
  #expression(region: number, offset: number, environment: number, field: number): string {
    return this.#required(region, offset, environment, field, this.expression);
  }

  /** The text of the expression in the required field `field` as an operand; see {@link operand}. */
  #operand(
    region: number,
    offset: number,
    environment: number,
    field: number,
    priority: number,
  ): string {
    const reader = this.#reader;
    const word = reader.value(region, offset, environment, field);
    if (word === 0) {
      throw this.#absent(region, offset, field);
    }
    return this.operand(reader.region, astPayload(word), reader.environment, priority);
  }

  /** The string in the required field `field`. */
  #text(region: number, offset: number, environment: number, field: number): string {
    const text = this.#reader.string(region, offset, environment, field);
    if (text === undefined) {
      throw this.#absent(region, offset, field);
    }
    return text;
  }

  /** The integer in the required field `field` of the record at `offset`. */
  #integer(region: number, offset: number, environment: number, field: number): number {
    const value = this.#reader.integer(region, offset, environment, field);
    if (value === undefined) {
      throw this.#absent(region, offset, field);
    }
    return value;
  }

  /**
   * Appends the elements of the resolved list word `list` to
   * {@link #elements} and returns where they start. The caller reads them up
   * to the length of the storage and then sets the length back to the start.
   */
  #read(region: number, environment: number, list: number): number {
    const elements = this.#elements;
    const base = elements.length;
    this.#reader.elements(region, environment, list, elements);
    return base;
  }

  /** The texts of the records of the resolved list word `list`, printed with `print`. */
  #each(region: number, environment: number, list: number, print: PrintRecord): string[] {
    const elements = this.#elements;
    const base = this.#read(region, environment, list);
    const end = elements.length;
    const texts: string[] = [];
    for (let at = base; at < end; at += 3) {
      texts.push(print.call(this, elements[at]!, astPayload(elements[at + 1]!), elements[at + 2]!));
    }
    elements.length = base;
    return texts;
  }

  /** The texts of the records of the list in field `field`, or `undefined` when the field is absent. */
  #list(
    region: number,
    offset: number,
    environment: number,
    field: number,
    print: PrintRecord,
  ): string[] | undefined {
    const reader = this.#reader;
    const list = reader.value(region, offset, environment, field);
    return list === 0 ? undefined : this.#each(reader.region, reader.environment, list, print);
  }

  /** The texts of the records of the list in the required field `field`. */
  #requiredList(
    region: number,
    offset: number,
    environment: number,
    field: number,
    print: PrintRecord,
  ): string[] {
    const texts = this.#list(region, offset, environment, field, print);
    if (texts === undefined) {
      throw this.#absent(region, offset, field);
    }
    return texts;
  }

  /** The strings of the list in field `field`, or `undefined` when the field is absent. */
  #strings(
    region: number,
    offset: number,
    environment: number,
    field: number,
  ): string[] | undefined {
    const reader = this.#reader;
    const list = reader.value(region, offset, environment, field);
    if (list === 0) {
      return undefined;
    }
    const elements = this.#elements;
    const base = this.#read(reader.region, reader.environment, list);
    const strings: string[] = [];
    for (let at = base; at < elements.length; at += 3) {
      strings.push(reader.text(elements[at]!, elements[at + 1]!));
    }
    elements.length = base;
    return strings;
  }

  /** The strings of the list in the required field `field`. */
  #requiredStrings(region: number, offset: number, environment: number, field: number): string[] {
    const strings = this.#strings(region, offset, environment, field);
    if (strings === undefined) {
      throw this.#absent(region, offset, field);
    }
    return strings;
  }

  /** The text of the string literal record in the required field `field`. */
  #stringLiteral(region: number, offset: number, environment: number, field: number): string {
    const reader = this.#reader;
    const word = reader.value(region, offset, environment, field);
    if (word === 0) {
      throw this.#absent(region, offset, field);
    }
    return this.#text(reader.region, astPayload(word), reader.environment, STRING.text);
  }

  /** `{name:Type}`, marked when the printer marks placeholders. */
  #placeholder(name: string, type: string): string {
    const text = `{${name}:${type}}`;
    if (this.#marking === null) {
      return text;
    }
    this.#marking.count++;
    return PLACEHOLDER_MARK_START + text + PLACEHOLDER_MARK_END;
  }

  /** The placeholder of position `position` of the statement's parameter list. */
  #positional(position: number, type: string): string {
    const name = parameterName(position);
    this.parameters[name] = this.#statement.parameters[position];
    this.positions[name] = position;
    return this.#placeholder(name, type);
  }

  /**
   * The value at `position` of the statement's parameter list as the literal
   * that a parameter record of the declared type `type` prints as
   * (`AST_PARAMETER_FIELDS.literal`): a boolean, a quoted string, or the text
   * of a number as it was written. The literal has no placeholder and adds
   * no entry to {@link parameters}.
   */
  #literal(position: number, type: string): string {
    const value = this.#statement.parameters[position];
    if (typeof value === 'boolean') {
      return value ? 'true' : 'false';
    }
    if (typeof value !== 'string') {
      throw new ASTLiteralValueError(position, type);
    }
    return type === STRING_TYPE ? quoteString(value) : value;
  }

  /**
   * Whether the argument at `index` of the arguments that start at `base` of
   * {@link #elements} is a parameter record of a number literal that this
   * printer prints as a placeholder ({@link printASTText}).
   */
  #argumentNumberPlaceholder(base: number, index: number): boolean {
    if (!this.#literalPlaceholders) {
      return false;
    }
    const elements = this.#elements;
    const at = base + index * 3;
    const reader = this.#reader;
    const region = elements[at]!;
    const offset = astPayload(elements[at + 1]!);
    const environment = elements[at + 2]!;
    return (
      reader.tag(region, offset) === AST_PARAMETER &&
      reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.literal) &&
      reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type) === NUMBER_TYPE
    );
  }

  /**
   * The value of the argument at `index` of the arguments that start at
   * `base` of {@link #elements} when the argument is a parameter record that
   * prints as a number literal (`number`) or as a string literal (not
   * `number`), and `undefined` for any other argument and for a printer that
   * prints such a record as a placeholder.
   */
  #argumentLiteral(base: number, index: number, number: boolean): string | undefined {
    if (this.#literalPlaceholders) {
      return undefined;
    }
    const elements = this.#elements;
    const at = base + index * 3;
    const reader = this.#reader;
    const region = elements[at]!;
    const offset = astPayload(elements[at + 1]!);
    const environment = elements[at + 2]!;
    if (
      reader.tag(region, offset) !== AST_PARAMETER ||
      !reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.literal)
    ) {
      return undefined;
    }
    const isString =
      reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type) === STRING_TYPE;
    const value =
      this.#statement.parameters[
        this.#integer(region, offset, environment, AST_PARAMETER_FIELDS.position)
      ];
    return typeof value === 'string' && isString !== number ? value : undefined;
  }

  /**
   * The placeholder of the named parameter `name` of parsed text, read in
   * `environment`: the placeholder of its position when a composition gives
   * it one, and otherwise its name, as written or as a composition renames
   * it.
   */
  #named(environment: number, name: string, type: string): string {
    const reader = this.#reader;
    const bound = reader.boundPosition(environment, name);
    if (bound !== -1) {
      return this.#positional(bound, type);
    }
    return this.#placeholder(reader.boundName(environment, name), type);
  }

  /**
   * The text of the `raw` record at `offset`, printed as written, with its
   * placeholders marked when the printer marks them. The record holds the
   * placeholders of its text, so the text is not scanned here. A placeholder
   * whose name a composition of the environment gives a position prints as
   * the `qpN` placeholder of that position, and one that a composition
   * renames prints under its new name. A placeholder that names a position
   * of the statement's parameter list (`qpN`) takes that position's value.
   * A record with an empty list holds text with a brace in which the scan
   * of its writer found no placeholder: its placeholders are not recorded.
   */
  #raw(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const sql = this.#text(region, offset, environment, RAW.sql);
    const list = reader.value(region, offset, environment, RAW.placeholders);
    if (list === 0) {
      return sql;
    }
    const marking = this.#marking;
    const elements = this.#elements;
    const base = this.#read(reader.region, reader.environment, list);
    const end = elements.length;
    if (base === end) {
      if (marking !== null) {
        marking.unscanned = true;
      }
      return sql;
    }
    const values = this.#statement.parameters;
    let out = '';
    let at = 0;
    for (let element = base; element < end; element += 3) {
      const placeholderRegion = elements[element]!;
      const placeholder = astPayload(elements[element + 1]!);
      const placeholderEnvironment = elements[element + 2]!;
      const name = this.#text(
        placeholderRegion,
        placeholder,
        placeholderEnvironment,
        RAW_PLACEHOLDER.name,
      );
      let written = name;
      const bound = environment === 0 ? -1 : reader.boundPosition(environment, name);
      if (bound !== -1) {
        written = parameterName(bound);
        this.parameters[written] = values[bound];
        this.positions[written] = bound;
      } else {
        if (environment !== 0) {
          written = reader.boundName(environment, name);
        }
        const position = POSITION_NAME.exec(written);
        if (position !== null && Number(position[1]) < values.length) {
          this.parameters[written] = values[Number(position[1])];
          this.positions[written] = Number(position[1]);
        }
      }
      if (written === name && marking === null) {
        continue;
      }
      const start = this.#integer(
        placeholderRegion,
        placeholder,
        placeholderEnvironment,
        RAW_PLACEHOLDER.start,
      );
      const stop = this.#integer(
        placeholderRegion,
        placeholder,
        placeholderEnvironment,
        RAW_PLACEHOLDER.end,
      );
      const text =
        written === name
          ? sql.slice(start, stop)
          : `{${written}:${this.#text(placeholderRegion, placeholder, placeholderEnvironment, RAW_PLACEHOLDER.type)}}`;
      out +=
        sql.slice(at, start) +
        (marking === null ? text : PLACEHOLDER_MARK_START + text + PLACEHOLDER_MARK_END);
      at = stop;
    }
    if (marking !== null) {
      marking.count += (end - base) / 3;
    }
    elements.length = base;
    return at === 0 ? sql : out + sql.slice(at);
  }

  /** Join clauses: one per line when pretty, one line otherwise. */
  #clauses(parts: string[]): string {
    return parts.join(this.#pretty ? '\n' : ' ');
  }

  /**
   * A clause keyword and its list: `KEYWORD a, b`, or one item per indented
   * line when pretty and the list is long.
   */
  #listClause(keyword: string, items: string[]): string {
    if (
      !this.#pretty ||
      items.length < 2 ||
      items.every((item) => !item.includes('\n') && item.length < 40)
    ) {
      return `${keyword} ${items.join(', ')}`;
    }
    return `${keyword}\n${items.map((item) => indent(item)).join(',\n')}`;
  }

  /** A query inside parentheses, on its own indented lines when pretty. */
  parenthesizedQuery(region: number, offset: number, environment: number): string {
    const inner = this.query(region, offset, environment);
    if (this.#pretty && inner.includes('\n')) {
      return `(\n${indent(inner)}\n)`;
    }
    return `(${inner})`;
  }

  /** A query, with its level mark first when a mark record wraps it and the printer marks levels. */
  query(region: number, offset: number, environment: number): string {
    const mark = this.#mark;
    this.#mark = -1;
    const tag = this.#reader.tag(region, offset);
    const text = this.#query(region, offset, environment);
    if (mark === -1 || !this.#marksLevels || (tag !== T.select && tag !== T.set_operation)) {
      return text;
    }
    this.#levelKinds[mark] = tag === T.select ? 'select' : 'set_operation';
    return `${LEVEL_MARK_START}${mark}${LEVEL_MARK_END}${text}`;
  }

  #query(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const tag = reader.tag(region, offset) as FamilyTag<'query_expression'>;
    // The correlation names of a query's own relations stay inside it.
    const aliases = this.#aliases.length;
    try {
      switch (tag) {
        case T.select:
          return this.#select(region, offset, environment);
        case T.set_operation: {
          const parts: string[] = [];
          this.#setOperation(region, offset, environment, parts);
          return this.#clauses(parts);
        }
        case T.raw:
          return this.#raw(region, offset, environment);
        default:
          throw new UnknownASTTagError(tag satisfies never, 'a query');
      }
    } finally {
      this.#aliases.length = aliases;
    }
  }

  /**
   * Appends the operands and the operators of the set operation at `offset`
   * to `parts`. A first operand that a composer chained to this set
   * operation (`chained` on both records) contributes its own operands in
   * place of a parenthesised query, and the level mark around it is not
   * printed.
   */
  #setOperation(region: number, offset: number, environment: number, parts: string[]): void {
    const reader = this.#reader;
    const first = reader.value(region, offset, environment, SET_OPERATION.first);
    if (first === 0) {
      throw this.#absent(region, offset, SET_OPERATION.first);
    }
    const firstRegion = reader.region;
    const firstOffset = astPayload(first);
    const firstEnvironment = reader.environment;
    const firstMark = reader.mark;
    if (
      reader.boolean(region, offset, environment, SET_OPERATION.chained) &&
      reader.tag(firstRegion, firstOffset) === T.set_operation &&
      reader.boolean(firstRegion, firstOffset, firstEnvironment, SET_OPERATION.chained)
    ) {
      this.#setOperation(firstRegion, firstOffset, firstEnvironment, parts);
    } else {
      this.#mark = firstMark;
      parts.push(this.setOperand(firstRegion, firstOffset, firstEnvironment));
    }
    const rest = reader.value(region, offset, environment, SET_OPERATION.rest);
    const operands = this.#elements;
    const base = this.#read(reader.region, reader.environment, rest);
    const end = operands.length;
    for (let at = base; at < end; at += 3) {
      const operandRegion = operands[at]!;
      const operand = astPayload(operands[at + 1]!);
      const operandEnvironment = operands[at + 2]!;
      const quantifier = reader.string(
        operandRegion,
        operand,
        operandEnvironment,
        SET_OPERAND.quantifier,
      );
      const operator = this.#text(operandRegion, operand, operandEnvironment, SET_OPERAND.operator);
      parts.push(
        `${operator.toUpperCase()}${quantifier === undefined ? '' : ` ${quantifier.toUpperCase()}`}`,
        this.#required(
          operandRegion,
          operand,
          operandEnvironment,
          SET_OPERAND.query,
          this.setOperand,
        ),
      );
    }
    operands.length = base;
  }

  /** A nested chain keeps its parentheses; a plain select needs none. */
  setOperand(region: number, offset: number, environment: number): string {
    return this.#reader.tag(region, offset) === T.select
      ? this.query(region, offset, environment)
      : this.parenthesizedQuery(region, offset, environment);
  }

  #select(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const parts: string[] = [];

    const withClause = reader.value(region, offset, environment, SELECT.with);
    if (withClause !== 0) {
      const withRegion = reader.region;
      const withEnvironment = reader.environment;
      const recursive = reader.boolean(
        withRegion,
        astPayload(withClause),
        withEnvironment,
        WITH_CLAUSE.recursive,
      )
        ? 'RECURSIVE '
        : '';
      parts.push(
        this.#listClause(
          `WITH ${recursive}`.trimEnd(),
          this.#requiredList(
            withRegion,
            astPayload(withClause),
            withEnvironment,
            WITH_CLAUSE.items,
            this.withItem,
          ),
        ),
      );
    }

    let head = 'SELECT';
    const distinct = reader.value(region, offset, environment, SELECT.distinct);
    if (distinct !== 0) {
      head += ' DISTINCT';
      const on = this.#list(
        reader.region,
        astPayload(distinct),
        reader.environment,
        SELECT_DISTINCT.on,
        this.expression,
      );
      if (on !== undefined) {
        head += ` ON (${on.join(', ')})`;
      }
    }
    parts.push(
      this.#listClause(
        head,
        this.#requiredList(region, offset, environment, SELECT.items, this.expression),
      ),
    );

    const from = this.#field(region, offset, environment, SELECT.from, this.relation);
    if (from !== undefined) {
      parts.push(`FROM ${from}`);
    }
    const prewhere = this.#field(region, offset, environment, SELECT.prewhere, this.expression);
    if (prewhere !== undefined) {
      parts.push(`PREWHERE ${prewhere}`);
    }
    const where = this.#field(region, offset, environment, SELECT.where, this.expression);
    if (where !== undefined) {
      parts.push(`WHERE ${where}`);
    }
    const groupBy = reader.value(region, offset, environment, SELECT.group_by);
    if (groupBy !== 0) {
      const groupRegion = reader.region;
      const groupEnvironment = reader.environment;
      const group = astPayload(groupBy);
      const groupTag = reader.tag(groupRegion, group) as FamilyTag<'group_by'>;
      switch (groupTag) {
        case T.all:
          parts.push('GROUP BY ALL');
          break;
        case T.grouping_sets:
          parts.push(
            `GROUP BY GROUPING SETS (${this.#requiredList(groupRegion, group, groupEnvironment, GROUPING_SETS.value, this.groupingSet).join(', ')})`,
          );
          break;
        case T.items:
          parts.push(
            this.#listClause(
              'GROUP BY',
              this.#requiredList(
                groupRegion,
                group,
                groupEnvironment,
                ITEMS.value,
                this.expression,
              ),
            ),
          );
          break;
        default:
          throw new UnknownASTTagError(groupTag satisfies never, 'a GROUP BY clause');
      }
    }
    if (reader.boolean(region, offset, environment, SELECT.with_rollup)) {
      parts.push('WITH ROLLUP');
    }
    if (reader.boolean(region, offset, environment, SELECT.with_cube)) {
      parts.push('WITH CUBE');
    }
    if (reader.boolean(region, offset, environment, SELECT.with_totals)) {
      parts.push('WITH TOTALS');
    }
    const having = this.#field(region, offset, environment, SELECT.having, this.expression);
    if (having !== undefined) {
      parts.push(`HAVING ${having}`);
    }
    const windows = this.#list(region, offset, environment, SELECT.windows, this.namedWindow);
    if (windows !== undefined) {
      parts.push(`WINDOW ${windows.join(', ')}`);
    }
    const qualify = this.#field(region, offset, environment, SELECT.qualify, this.expression);
    if (qualify !== undefined) {
      parts.push(`QUALIFY ${qualify}`);
    }
    const orderBy = this.#list(region, offset, environment, SELECT.order_by, this.sort);
    const orderByAll = reader.value(region, offset, environment, SELECT.order_by_all);
    if (orderBy !== undefined || orderByAll !== 0) {
      let clause: string;
      if (orderByAll !== 0) {
        const allRegion = reader.region;
        const allEnvironment = reader.environment;
        const all = astPayload(orderByAll);
        clause = 'ORDER BY ALL';
        const direction = reader.string(allRegion, all, allEnvironment, ORDER_BY_ALL.direction);
        if (direction !== undefined) {
          clause += ` ${direction.toUpperCase()}`;
        }
        const nulls = reader.string(allRegion, all, allEnvironment, ORDER_BY_ALL.nulls);
        if (nulls !== undefined) {
          clause += ` NULLS ${nulls.toUpperCase()}`;
        }
      } else {
        clause = this.#listClause('ORDER BY', orderBy!);
      }
      const interpolate = this.#list(
        region,
        offset,
        environment,
        SELECT.interpolate,
        this.interpolation,
      );
      if (interpolate !== undefined) {
        clause += ` INTERPOLATE (${interpolate.join(', ')})`;
      }
      parts.push(clause);
    }
    const limitBy = reader.value(region, offset, environment, SELECT.limit_by);
    if (limitBy !== 0) {
      parts.push(this.#limitBy(reader.region, astPayload(limitBy), reader.environment));
    }
    const limit = reader.value(region, offset, environment, SELECT.limit);
    const limitRegion = reader.region;
    const limitEnvironment = reader.environment;
    if (limit !== 0 && reader.tag(limitRegion, astPayload(limit)) === T.rows) {
      const count = this.#limitCount(limitRegion, astPayload(limit), limitEnvironment, ROWS.count);
      const bound = reader.has(region, offset, environment, SELECT.offset)
        ? `${this.#limitCount(region, offset, environment, SELECT.offset)}, ${count}`
        : count;
      const ties = reader.boolean(limitRegion, astPayload(limit), limitEnvironment, ROWS.with_ties);
      parts.push(`LIMIT ${bound}${ties ? ' WITH TIES' : ''}`);
    } else if (limit !== 0) {
      parts.push(`LIMIT ${this.#limitRange(limitRegion, astPayload(limit), limitEnvironment)}`);
    } else {
      const rowOffset = this.#field(region, offset, environment, SELECT.offset, this.expression);
      if (rowOffset !== undefined) {
        parts.push(`OFFSET ${rowOffset}`);
      }
    }
    const settings = this.#list(region, offset, environment, SELECT.settings, this.setting);
    if (settings !== undefined) {
      parts.push(`SETTINGS ${settings.join(', ')}`);
    }
    const intoOutfile = this.#field(
      region,
      offset,
      environment,
      SELECT.into_outfile,
      this.intoOutfile,
    );
    if (intoOutfile !== undefined) {
      parts.push(intoOutfile);
    }
    const format = reader.value(region, offset, environment, SELECT.format);
    if (format !== 0) {
      const formatRegion = reader.region;
      const formatEnvironment = reader.environment;
      parts.push(
        `FORMAT ${this.#text(formatRegion, astPayload(format), formatEnvironment, SELECT_FORMAT.name)}`,
      );
      const formatSettings = this.#list(
        formatRegion,
        astPayload(format),
        formatEnvironment,
        SELECT_FORMAT.settings,
        this.setting,
      );
      if (formatSettings !== undefined) {
        parts.push(`SETTINGS ${formatSettings.join(', ')}`);
      }
    }
    return this.#clauses(parts);
  }

  /** One set of `GROUPING SETS`: a list of expressions. */
  groupingSet(region: number, offset: number, environment: number): string {
    const list = astWord(AST_LIST_KIND, offset);
    return `(${this.#each(region, environment, list, this.expression).join(', ')})`;
  }

  interpolation(region: number, offset: number, environment: number): string {
    const column = quoteIdentifierIfNeeded(
      this.#text(region, offset, environment, INTERPOLATION.column),
    );
    const expression = this.#field(
      region,
      offset,
      environment,
      INTERPOLATION.expression,
      this.expression,
    );
    return expression === undefined ? column : `${column} AS ${expression}`;
  }

  #limitBy(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const count = this.#expression(region, offset, environment, SELECT_LIMIT_BY.count);
    const rowOffset = this.#field(
      region,
      offset,
      environment,
      SELECT_LIMIT_BY.offset,
      this.expression,
    );
    const bound = rowOffset === undefined ? count : `${rowOffset}, ${count}`;
    const by = reader.value(region, offset, environment, SELECT_LIMIT_BY.by);
    const list =
      astKind(by) === AST_LIST_KIND
        ? this.#each(reader.region, reader.environment, by, this.expression).join(', ')
        : 'ALL';
    return `LIMIT ${bound} BY ${list}`;
  }

  /** The count in field `field`, in parentheses when its text begins with an `after(…)` or `until(…)` call. */
  #limitCount(region: number, offset: number, environment: number, field: number): string {
    return limitCountText(this.#expression(region, offset, environment, field));
  }

  /** The optional row count and offset before the range boundary, from the bound in field `field`. */
  #limitBound(region: number, offset: number, environment: number, field: number): string {
    const reader = this.#reader;
    const word = reader.value(region, offset, environment, field);
    if (word === 0) {
      return '';
    }
    const boundRegion = reader.region;
    const boundEnvironment = reader.environment;
    const bound = astPayload(word);
    const count = this.#limitCount(boundRegion, bound, boundEnvironment, LIMIT_BOUND.count);
    const ties = reader.boolean(boundRegion, bound, boundEnvironment, LIMIT_BOUND.with_ties)
      ? 'WITH TIES '
      : '';
    return reader.has(boundRegion, bound, boundEnvironment, LIMIT_BOUND.offset)
      ? `${this.#limitCount(boundRegion, bound, boundEnvironment, LIMIT_BOUND.offset)}, ${count} ${ties}`
      : `${count} ${ties}`;
  }

  /** A `LIMIT` range: an `after` or an `until` record. */
  #limitRange(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const tag = reader.tag(region, offset) as Exclude<FamilyTag<'limit'>, typeof T.rows>;
    switch (tag) {
      case T.until:
        return `${this.#limitBound(region, offset, environment, UNTIL.bound)}UNTIL ${this.#expression(region, offset, environment, UNTIL.end)}`;
      case T.after: {
        let text = `${this.#limitBound(region, offset, environment, AFTER.bound)}AFTER ${this.#expression(region, offset, environment, AFTER.start)}`;
        if (reader.boolean(region, offset, environment, AFTER.all)) {
          text += ' ALL';
        }
        const until = this.#field(region, offset, environment, AFTER.until, this.expression);
        if (until !== undefined) {
          text += ` UNTIL ${until}`;
        }
        return text;
      }
      default:
        throw new UnknownASTTagError(tag satisfies never, 'a LIMIT clause');
    }
  }

  withItem(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const tag = reader.tag(region, offset) as FamilyTag<'with_item'>;
    switch (tag) {
      case T.scalar:
        return `${this.#operand(region, offset, environment, SCALAR.expression, 1)} AS ${quoteIdentifierIfNeeded(this.#text(region, offset, environment, SCALAR.alias))}`;
      case T.cte: {
        const names = this.#strings(region, offset, environment, CTE.columns);
        const columns =
          names === undefined ? '' : ` (${names.map(quoteIdentifierIfNeeded).join(', ')})`;
        const materialized = reader.boolean(region, offset, environment, CTE.materialized)
          ? 'MATERIALIZED '
          : '';
        return `${quoteIdentifierIfNeeded(this.#text(region, offset, environment, CTE.name))}${columns} AS ${materialized}${this.#required(region, offset, environment, CTE.query, this.parenthesizedQuery)}`;
      }
      default:
        throw new UnknownASTTagError(tag satisfies never, 'a WITH entry');
    }
  }

  setting(region: number, offset: number, environment: number): string {
    const name = this.#text(region, offset, environment, SETTING.name);
    const value = this.#field(region, offset, environment, SETTING.value, this.expression);
    return value === undefined ? name : `${name} = ${value}`;
  }

  intoOutfile(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    let clause = `INTO OUTFILE ${this.#stringLiteral(region, offset, environment, INTO_OUTFILE.path)}`;
    if (reader.boolean(region, offset, environment, INTO_OUTFILE.stdout)) {
      clause += ' AND STDOUT';
    }
    const mode = reader.string(region, offset, environment, INTO_OUTFILE.mode);
    if (mode !== undefined) {
      clause += ` ${mode.toUpperCase()}`;
    }
    const compression = reader.value(region, offset, environment, INTO_OUTFILE.compression);
    if (compression !== 0) {
      const compressionRegion = reader.region;
      const compressionEnvironment = reader.environment;
      const record = astPayload(compression);
      clause += ` COMPRESSION ${this.#stringLiteral(compressionRegion, record, compressionEnvironment, INTO_OUTFILE_COMPRESSION.method)}`;
      const level = this.#field(
        compressionRegion,
        record,
        compressionEnvironment,
        INTO_OUTFILE_COMPRESSION.level,
        this.expression,
      );
      if (level !== undefined) {
        clause += ` LEVEL ${level}`;
      }
    }
    return clause;
  }

  sort(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    let out = this.#expression(region, offset, environment, SORT.expression);
    const direction = reader.string(region, offset, environment, SORT.direction);
    if (direction !== undefined) {
      out += ` ${direction.toUpperCase()}`;
    }
    const nulls = reader.string(region, offset, environment, SORT.nulls);
    if (nulls !== undefined) {
      out += ` NULLS ${nulls.toUpperCase()}`;
    }
    const collate = this.#field(region, offset, environment, SORT.collate, this.expression);
    if (collate !== undefined) {
      out += ` COLLATE ${collate}`;
    }
    const fill = reader.value(region, offset, environment, SORT.fill);
    if (fill !== 0) {
      const fillRegion = reader.region;
      const fillEnvironment = reader.environment;
      const record = astPayload(fill);
      out += ' WITH FILL';
      const from = this.#field(
        fillRegion,
        record,
        fillEnvironment,
        SORT_FILL.from,
        this.expression,
      );
      if (from !== undefined) {
        out += ` FROM ${from}`;
      }
      const to = this.#field(fillRegion, record, fillEnvironment, SORT_FILL.to, this.expression);
      if (to !== undefined) {
        out += ` TO ${to}`;
      }
      const step = this.#field(
        fillRegion,
        record,
        fillEnvironment,
        SORT_FILL.step,
        this.expression,
      );
      if (step !== undefined) {
        out += ` STEP ${step}`;
      }
      const staleness = this.#field(
        fillRegion,
        record,
        fillEnvironment,
        SORT_FILL.staleness,
        this.expression,
      );
      if (staleness !== undefined) {
        out += ` STALENESS ${staleness}`;
      }
    }
    return out;
  }

  namedWindow(region: number, offset: number, environment: number): string {
    const name = this.#text(region, offset, environment, NAMED_WINDOW.name);
    return `${quoteIdentifierIfNeeded(name)} AS ${this.#required(region, offset, environment, NAMED_WINDOW.spec, this.windowSpec)}`;
  }

  windowSpec(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const parts: string[] = [];
    const parent = reader.string(region, offset, environment, WINDOW_SPEC.parent);
    if (parent !== undefined) {
      parts.push(quoteIdentifierIfNeeded(parent));
    }
    const partitionBy = this.#list(
      region,
      offset,
      environment,
      WINDOW_SPEC.partition_by,
      this.expression,
    );
    if (partitionBy !== undefined) {
      parts.push(`PARTITION BY ${partitionBy.join(', ')}`);
    }
    const orderBy = this.#list(region, offset, environment, WINDOW_SPEC.order_by, this.sort);
    if (orderBy !== undefined) {
      parts.push(`ORDER BY ${orderBy.join(', ')}`);
    }
    const frame = reader.value(region, offset, environment, WINDOW_SPEC.frame);
    if (frame !== 0) {
      const frameRegion = reader.region;
      const frameEnvironment = reader.environment;
      const record = astPayload(frame);
      const unit = this.#text(frameRegion, record, frameEnvironment, WINDOW_FRAME.unit);
      const start = this.#required(
        frameRegion,
        record,
        frameEnvironment,
        WINDOW_FRAME.start,
        this.frameBound,
      );
      const end = this.#field(
        frameRegion,
        record,
        frameEnvironment,
        WINDOW_FRAME.end,
        this.frameBound,
      );
      parts.push(
        `${unit.toUpperCase()} ${end === undefined ? start : `BETWEEN ${start} AND ${end}`}`,
      );
    }
    return `(${parts.join(' ')})`;
  }

  frameBound(region: number, offset: number, environment: number): string {
    const tag = this.#reader.tag(region, offset) as FamilyTag<'frame_bound'>;
    switch (tag) {
      case T.unbounded_preceding:
        return 'UNBOUNDED PRECEDING';
      case T.unbounded_following:
        return 'UNBOUNDED FOLLOWING';
      case T.current_row:
        return 'CURRENT ROW';
      case T.preceding:
        return `${this.#expression(region, offset, environment, PRECEDING.offset)} PRECEDING`;
      case T.following:
        return `${this.#expression(region, offset, environment, FOLLOWING.offset)} FOLLOWING`;
      default:
        throw new UnknownASTTagError(tag satisfies never, 'a frame bound');
    }
  }

  relation(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const tag = reader.tag(region, offset) as FamilyTag<'relation'>;
    switch (tag) {
      case T.raw:
        return this.#raw(region, offset, environment);
      case T.table:
        return (
          this.#required(region, offset, environment, TABLE.name, this.identifier) +
          this.#modifiers(region, offset, environment, TABLE)
        );
      case T.table_function: {
        const name = this.#text(region, offset, environment, TABLE_FUNCTION.name);
        const elements = this.#elements;
        const list = reader.value(region, offset, environment, TABLE_FUNCTION.args);
        if (list === 0) {
          throw this.#absent(region, offset, TABLE_FUNCTION.args);
        }
        const base = this.#read(reader.region, reader.environment, list);
        const args = this.#arguments(name, base, elements.length);
        elements.length = base;
        return `${name}(${args})${this.#modifiers(region, offset, environment, TABLE_FUNCTION)}`;
      }
      case T.derived:
        return (
          this.#required(region, offset, environment, DERIVED.query, this.parenthesizedQuery) +
          this.#modifiers(region, offset, environment, DERIVED)
        );
      case T.array_join: {
        const keyword = reader.boolean(region, offset, environment, ARRAY_JOIN.outer)
          ? 'LEFT ARRAY JOIN'
          : 'ARRAY JOIN';
        return this.#clauses([
          this.#required(region, offset, environment, ARRAY_JOIN.left, this.relation),
          `${keyword} ${this.#requiredList(region, offset, environment, ARRAY_JOIN.items, this.expression).join(', ')}`,
        ]);
      }
      case T.join:
        return this.#join(region, offset, environment);
      default:
        throw new UnknownASTTagError(tag satisfies never, 'a relation');
    }
  }

  /**
   * A join. On a join that names its subqueries (`names_subqueries`), each
   * operand that is a derived table without an alias prints with the first
   * `__subquery_N` name that no correlation name of the two operands takes.
   * The names are assigned when both operands have printed, the left one
   * first, so they depend only on the statement.
   */
  #join(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const names = reader.boolean(region, offset, environment, JOIN.names_subqueries);
    const first = this.#aliases.length;
    const leftWord = reader.value(region, offset, environment, JOIN.left);
    if (leftWord === 0) {
      throw this.#absent(region, offset, JOIN.left);
    }
    const leftRegion = reader.region;
    const leftEnvironment = reader.environment;
    const leftUnnamed = names && this.#unnamed(leftRegion, astPayload(leftWord), leftEnvironment);
    let left = this.relation(leftRegion, astPayload(leftWord), leftEnvironment);
    const rightWord = reader.value(region, offset, environment, JOIN.right);
    if (rightWord === 0) {
      throw this.#absent(region, offset, JOIN.right);
    }
    const rightRegion = reader.region;
    const rightEnvironment = reader.environment;
    const rightTag = reader.tag(rightRegion, astPayload(rightWord));
    const rightUnnamed =
      names && this.#unnamed(rightRegion, astPayload(rightWord), rightEnvironment);
    const rightText = this.relation(rightRegion, astPayload(rightWord), rightEnvironment);
    if (leftUnnamed) {
      left += ` AS ${this.#subqueryAlias(first)}`;
    }
    // A join on the right is a join group, which ClickHouse reads as a derived table.
    const right =
      rightTag === T.join || rightTag === T.array_join
        ? `(${rightText})`
        : rightUnnamed
          ? `${rightText} AS ${this.#subqueryAlias(first)}`
          : rightText;
    const kind = this.#text(region, offset, environment, JOIN.kind);
    if (kind === 'comma') {
      return `${left}, ${right}`;
    }
    const words: string[] = [];
    const locality = reader.string(region, offset, environment, JOIN.locality);
    if (locality !== undefined) {
      words.push(locality.toUpperCase());
    }
    if (reader.boolean(region, offset, environment, JOIN.natural)) {
      words.push('NATURAL');
    }
    const strictness = reader.string(region, offset, environment, JOIN.strictness);
    if (strictness !== undefined) {
      words.push(strictness.toUpperCase());
    }
    words.push(kind.toUpperCase(), 'JOIN');
    let out = `${words.join(' ')} ${right}`;
    if (reader.has(region, offset, environment, JOIN.on)) {
      // An alias at the top of an ON expression needs its parentheses.
      out += ` ON ${this.#operand(region, offset, environment, JOIN.on, 1)}`;
    } else {
      const using = this.#list(region, offset, environment, JOIN.using, this.expression);
      if (using !== undefined) {
        out += ` USING (${using.join(', ')})`;
      }
    }
    return this.#clauses([left, out]);
  }

  /** Whether the relation at `offset` is a derived table without an alias. */
  #unnamed(region: number, offset: number, environment: number): boolean {
    const reader = this.#reader;
    return (
      reader.tag(region, offset) === T.derived &&
      !reader.has(region, offset, environment, DERIVED.alias)
    );
  }

  /** The first `__subquery_N` that no correlation name from `first` on takes; it is taken. */
  #subqueryAlias(first: number): string {
    const aliases = this.#aliases;
    let index = 1;
    let name = '__subquery_1';
    for (let at = first; at < aliases.length; at++) {
      if (aliases[at] === name) {
        name = `__subquery_${++index}`;
        at = first - 1;
      }
    }
    aliases.push(name);
    return name;
  }

  #modifiers(region: number, offset: number, environment: number, fields: ModifierFields): string {
    const reader = this.#reader;
    let out = '';
    const alias = reader.string(region, offset, environment, fields.alias);
    if (alias !== undefined) {
      this.#aliases.push(alias);
      out += ` AS ${quoteIdentifierIfNeeded(alias)}`;
      const columns = this.#strings(region, offset, environment, fields.columns);
      if (columns !== undefined) {
        out += ` (${columns.map(quoteIdentifierIfNeeded).join(', ')})`;
      }
    }
    if (reader.boolean(region, offset, environment, fields.final)) {
      out += ' FINAL';
    }
    const sample = reader.value(region, offset, environment, fields.sample);
    if (sample !== 0) {
      const sampleRegion = reader.region;
      const sampleEnvironment = reader.environment;
      const record = astPayload(sample);
      out += ` SAMPLE ${this.#operand(sampleRegion, record, sampleEnvironment, TABLE_SAMPLE.ratio, ADDITIVE_PRIORITY)}`;
      if (reader.has(sampleRegion, record, sampleEnvironment, TABLE_SAMPLE.offset)) {
        out += ` OFFSET ${this.#operand(sampleRegion, record, sampleEnvironment, TABLE_SAMPLE.offset, ADDITIVE_PRIORITY)}`;
      }
    }
    return out;
  }

  /** The expression at `offset` as an operand that must bind at least as tightly as `priority`. */
  operand(region: number, offset: number, environment: number, priority: number): string {
    const own = this.#precedence(region, offset, environment);
    const text = this.expression(region, offset, environment);
    return own !== undefined && own < priority ? `(${text})` : text;
  }

  /**
   * How tightly the expression at `offset` binds, on ClickHouse's priority
   * scale, or `undefined` for one that never needs parentheses as an operand.
   */
  #precedence(region: number, offset: number, environment: number): number | undefined {
    const reader = this.#reader;
    switch (reader.tag(region, offset)) {
      case T.call: {
        if (!reader.boolean(region, offset, environment, CALL.operator)) {
          return undefined;
        }
        const name = this.#text(region, offset, environment, CALL.name);
        if (name === 'if') {
          return CONDITIONAL_PRIORITY - 1;
        }
        return unaryOperator(name)?.priority ?? binaryOperator(name)?.priority;
      }
      case T.aliased:
      case T.raw:
        return 0;
      case T.lambda:
        return LAMBDA_PRIORITY;
      case T.between:
        return BETWEEN_PRIORITY;
      case T.cast:
        return reader.boolean(region, offset, environment, CAST.operator)
          ? POSTFIX_PRIORITY
          : undefined;
      case T.number:
        // A signed literal is one token, but `-1::T` and `x - -1` both need care.
        return this.#text(region, offset, environment, NUMBER.text).startsWith('-')
          ? POSTFIX_PRIORITY
          : undefined;
      case AST_PARAMETER: {
        // A literal slot value prints as its literal, so a negative number takes its care.
        if (
          !reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.literal) ||
          reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type) !== NUMBER_TYPE
        ) {
          return undefined;
        }
        if (this.#literalPlaceholders) {
          // The text of a plan holds no value, so the placeholder takes that care for every value.
          return POSTFIX_PRIORITY;
        }
        const value =
          this.#statement.parameters[
            this.#integer(region, offset, environment, AST_PARAMETER_FIELDS.position)
          ];
        return typeof value === 'string' && value.startsWith('-') ? POSTFIX_PRIORITY : undefined;
      }
      default:
        return undefined;
    }
  }

  /** A dotted name: an `identifier` record or a `name` record, whose parts are their first field. */
  identifier(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const parts = reader.value(region, offset, environment, IDENTIFIER.parts);
    if (parts === 0) {
      throw this.#absent(region, offset, IDENTIFIER.parts);
    }
    const elements = this.#elements;
    const base = this.#read(reader.region, reader.environment, parts);
    const end = elements.length;
    let out = '';
    for (let at = base; at < end; at += 3) {
      const partRegion = elements[at]!;
      const part = elements[at + 1]!;
      const partEnvironment = elements[at + 2]!;
      if (at > base) {
        out += '.';
      }
      out +=
        astKind(part) === AST_STRING
          ? printIdentifierPart(reader.text(partRegion, part))
          : this.#named(
              partEnvironment,
              this.#text(partRegion, astPayload(part), partEnvironment, QUERY_PARAMETER.name),
              this.#text(partRegion, astPayload(part), partEnvironment, QUERY_PARAMETER.type),
            );
    }
    elements.length = base;
    return out;
  }

  expression(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const tag = reader.tag(region, offset) as ExpressionTag;
    switch (tag) {
      case T.identifier:
        return this.identifier(region, offset, environment);
      case T.number:
        return this.#text(region, offset, environment, NUMBER.text);
      case T.string:
        return this.#text(region, offset, environment, STRING.text);
      case T.null:
        return 'NULL';
      case T.bool:
        return reader.boolean(region, offset, environment, BOOL.value) ? 'true' : 'false';
      case T.param:
        return this.#named(
          environment,
          this.#text(region, offset, environment, PARAM.name),
          this.#text(region, offset, environment, PARAM.type),
        );
      case AST_PARAMETER: {
        const type = reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type);
        if (type === undefined) {
          throw new LoweringError('a parameter without a declared type has no placeholder');
        }
        const position = this.#integer(region, offset, environment, AST_PARAMETER_FIELDS.position);
        return !this.#literalPlaceholders &&
          reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.literal)
          ? this.#literal(position, type)
          : this.#positional(position, type);
      }
      case T.call:
        return this.#call(region, offset, environment);
      case T.aliased:
        return `${this.#operand(region, offset, environment, ALIASED.expression, 1)} AS ${quoteIdentifierIfNeeded(this.#text(region, offset, environment, ALIASED.alias))}`;
      case T.case: {
        const parts = ['CASE'];
        const operand = this.#field(region, offset, environment, CASE.operand, this.expression);
        if (operand !== undefined) {
          parts.push(operand);
        }
        parts.push(
          ...this.#requiredList(region, offset, environment, CASE.branches, this.caseBranch),
        );
        const otherwise = this.#field(region, offset, environment, CASE.else, this.expression);
        if (otherwise !== undefined) {
          parts.push(`ELSE ${otherwise}`);
        }
        parts.push('END');
        return parts.join(' ');
      }
      case T.cast: {
        const type = this.#text(region, offset, environment, CAST.type);
        if (reader.boolean(region, offset, environment, CAST.operator)) {
          return `${this.#operand(region, offset, environment, CAST.expression, POSTFIX_PRIORITY)}::${type}`;
        }
        return `CAST(${this.#expression(region, offset, environment, CAST.expression)} AS ${type})`;
      }
      case T.lambda: {
        const params = this.#requiredStrings(region, offset, environment, LAMBDA.params);
        const head =
          params.length === 1
            ? quoteIdentifierIfNeeded(params[0]!)
            : `(${params.map(quoteIdentifierIfNeeded).join(', ')})`;
        return `${head} -> ${this.#operand(region, offset, environment, LAMBDA.body, LAMBDA_PRIORITY)}`;
      }
      case T.interval: {
        let out = `INTERVAL ${this.#operand(region, offset, environment, INTERVAL.value, ADDITIVE_PRIORITY)}`;
        const unit = reader.string(region, offset, environment, INTERVAL.unit);
        if (unit !== undefined) {
          out += ` ${unit}`;
        }
        const toUnit = reader.string(region, offset, environment, INTERVAL.to_unit);
        if (toUnit !== undefined) {
          out += ` TO ${toUnit}`;
        }
        return out;
      }
      case T.extract:
        return `EXTRACT(${this.#text(region, offset, environment, EXTRACT.unit)} FROM ${this.#expression(region, offset, environment, EXTRACT.expression)})`;
      case T.between: {
        const keyword = reader.boolean(region, offset, environment, BETWEEN.negated)
          ? 'NOT BETWEEN'
          : 'BETWEEN';
        const priority = BETWEEN_PRIORITY + 1;
        return `${this.#operand(region, offset, environment, BETWEEN.expression, priority)} ${keyword} ${this.#operand(region, offset, environment, BETWEEN.lower, priority)} AND ${this.#operand(region, offset, environment, BETWEEN.upper, priority)}`;
      }
      case T.subquery:
        return this.#required(region, offset, environment, SUBQUERY.query, this.parenthesizedQuery);
      case T.array:
        return `[${this.#requiredList(region, offset, environment, ARRAY.items, this.expression).join(', ')}]`;
      case T.tuple: {
        // A lambda inside a tuple needs its parentheses, or its parameter list
        // would be read as the tuple's own items.
        const items = this.#requiredList(region, offset, environment, TUPLE.items, this.tupleItem);
        return items.length === 1 ? `(${items[0]},)` : `(${items.join(', ')})`;
      }
      case T.star: {
        const qualifier = this.#field(region, offset, environment, STAR.qualifier, this.identifier);
        const matcher = this.#field(region, offset, environment, STAR.like, this.starMatcher);
        return `${qualifier === undefined ? '' : `${qualifier}.`}*${matcher ?? ''}${this.#transformers(region, offset, environment, STAR.transformers)}`;
      }
      case T.map:
        return `{${this.#requiredList(region, offset, environment, MAP.entries, this.mapEntry).join(', ')}}`;
      case T.columns: {
        const qualifier = this.#field(
          region,
          offset,
          environment,
          COLUMNS.qualifier,
          this.identifier,
        );
        return `${qualifier === undefined ? '' : `${qualifier}.`}COLUMNS(${this.#required(region, offset, environment, COLUMNS.match, this.columnsMatch)})${this.#transformers(region, offset, environment, COLUMNS.transformers)}`;
      }
      case T.raw:
        return this.#raw(region, offset, environment);
      default:
        throw new UnknownASTTagError(tag satisfies never, 'an expression');
    }
  }

  caseBranch(region: number, offset: number, environment: number): string {
    return `WHEN ${this.#expression(region, offset, environment, CASE_BRANCH.when)} THEN ${this.#expression(region, offset, environment, CASE_BRANCH.then)}`;
  }

  tupleItem(region: number, offset: number, environment: number): string {
    return this.operand(region, offset, environment, LAMBDA_PRIORITY + 1);
  }

  mapEntry(region: number, offset: number, environment: number): string {
    return `${this.#expression(region, offset, environment, MAP_ENTRY.key)}: ${this.#expression(region, offset, environment, MAP_ENTRY.value)}`;
  }

  starMatcher(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const negated = reader.boolean(region, offset, environment, STAR_MATCHER.negated) ? 'NOT ' : '';
    const keyword = reader.boolean(region, offset, environment, STAR_MATCHER.insensitive)
      ? 'ILIKE'
      : 'LIKE';
    return ` ${negated}${keyword} ${this.#stringLiteral(region, offset, environment, STAR_MATCHER.pattern)}`;
  }

  /** What a `COLUMNS` matcher or an `EXCEPT` transformer selects by: a `pattern` or a `names` record. */
  columnsMatch(region: number, offset: number, environment: number): string {
    const tag = this.#reader.tag(region, offset) as FamilyTag<'columns_match'>;
    switch (tag) {
      case T.pattern:
        return this.#stringLiteral(region, offset, environment, PATTERN.value);
      case T.names:
        return this.#requiredList(region, offset, environment, NAMES.value, this.identifier).join(
          ', ',
        );
      default:
        throw new UnknownASTTagError(tag satisfies never, 'a column matcher');
    }
  }

  #transformers(region: number, offset: number, environment: number, field: number): string {
    return this.#list(region, offset, environment, field, this.transformer)?.join('') ?? '';
  }

  transformer(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const tag = reader.tag(region, offset) as FamilyTag<'columns_transformer'>;
    switch (tag) {
      case T.except: {
        const strict = reader.boolean(region, offset, environment, EXCEPT.strict) ? 'STRICT ' : '';
        return ` EXCEPT ${strict}(${this.#required(region, offset, environment, EXCEPT.match, this.columnsMatch)})`;
      }
      case T.replace: {
        const strict = reader.boolean(region, offset, environment, REPLACE.strict) ? 'STRICT ' : '';
        return ` REPLACE ${strict}(${this.#requiredList(region, offset, environment, REPLACE.items, this.replaceItem).join(', ')})`;
      }
      case T.apply:
        return ` APPLY (${this.#expression(region, offset, environment, APPLY.expression)})`;
      default:
        throw new UnknownASTTagError(tag satisfies never, 'a column transformer');
    }
  }

  replaceItem(region: number, offset: number, environment: number): string {
    return `${this.#expression(region, offset, environment, REPLACE_ITEMS.expression)} AS ${quoteIdentifierIfNeeded(this.#text(region, offset, environment, REPLACE_ITEMS.name))}`;
  }

  /**
   * The argument list of a call or a table function named `name`: the
   * elements of {@link #elements} from `base` to `end`.
   */
  #arguments(name: string, base: number, end: number): string {
    const elements = this.#elements;
    const bare = BARE_QUERY_ARGUMENTS.has(name.toLowerCase());
    let out = '';
    for (let at = base; at < end; at += 3) {
      if (at > base) {
        out += ', ';
      }
      const region = elements[at]!;
      const offset = astPayload(elements[at + 1]!);
      const environment = elements[at + 2]!;
      out += bare
        ? this.bareQueryArgument(region, offset, environment)
        : this.expression(region, offset, environment);
    }
    return out;
  }

  /** An argument of a function that reads a query argument only without parentheses. */
  bareQueryArgument(region: number, offset: number, environment: number): string {
    return this.#reader.tag(region, offset) === T.subquery
      ? this.#required(region, offset, environment, SUBQUERY.query, this.query)
      : this.expression(region, offset, environment);
  }

  #call(region: number, offset: number, environment: number): string {
    const reader = this.#reader;
    const over = reader.value(region, offset, environment, CALL.over);
    const overRegion = reader.region;
    const overEnvironment = reader.environment;
    const name = this.#text(region, offset, environment, CALL.name);
    const list = reader.value(region, offset, environment, CALL.args);
    if (list === 0) {
      throw this.#absent(region, offset, CALL.args);
    }
    // The arguments are read once for the operator form and the function form.
    const elements = this.#elements;
    const base = this.#read(reader.region, reader.environment, list);
    let out: string | undefined;
    if (over === 0 && this.#plainOperator(region, offset, environment)) {
      if (reader.boolean(region, offset, environment, CALL.chained)) {
        this.#foldChain(name, base);
      }
      out = this.#operatorForm(name, base, elements.length);
    }
    out ??= this.#functionForm(region, offset, environment, name, base, elements.length);
    elements.length = base;
    if (over === 0) {
      return out;
    }
    return `${out} OVER ${
      astKind(over) === AST_STRING
        ? quoteIdentifierIfNeeded(reader.text(overRegion, over))
        : this.windowSpec(overRegion, astPayload(over), overEnvironment)
    }`;
  }

  /** Whether the call at `offset` is flagged as an operator and has no parameters and no filter. */
  #plainOperator(region: number, offset: number, environment: number): boolean {
    const reader = this.#reader;
    return (
      reader.boolean(region, offset, environment, CALL.operator) &&
      !reader.has(region, offset, environment, CALL.parameters) &&
      !reader.has(region, offset, environment, CALL.filter)
    );
  }

  /**
   * Folds the first argument of a chained call named `name`, whose arguments
   * are the elements of {@link #elements} from `base` to the end, into the
   * arguments: while the first argument is an operator call of the same name
   * without a window, parameters or a filter, its arguments take its place.
   * The fold continues into a folded call that is itself chained.
   */
  #foldChain(name: string, base: number): void {
    const reader = this.#reader;
    const elements = this.#elements;
    for (;;) {
      if (elements.length === base) {
        return;
      }
      const region = elements[base]!;
      const word = elements[base + 1]!;
      const environment = elements[base + 2]!;
      if (astKind(word) !== AST_RECORD) {
        return;
      }
      const offset = astPayload(word);
      if (
        reader.tag(region, offset) !== T.call ||
        reader.has(region, offset, environment, CALL.over) ||
        !this.#plainOperator(region, offset, environment) ||
        this.#text(region, offset, environment, CALL.name) !== name
      ) {
        return;
      }
      const chained = reader.boolean(region, offset, environment, CALL.chained);
      const list = reader.value(region, offset, environment, CALL.args);
      if (list === 0) {
        throw this.#absent(region, offset, CALL.args);
      }
      // The folded arguments are read behind the other arguments and then moved in front of them.
      const folded = this.#read(reader.region, reader.environment, list);
      for (let at = base + 3; at < folded; at++) {
        elements.push(elements[at]!);
      }
      elements.copyWithin(base, folded);
      elements.length = base + (elements.length - folded);
      if (!chained) {
        return;
      }
    }
  }

  /**
   * The function form of the call at `offset` without its `OVER` clause. The
   * call is named `name` and its arguments are the elements of
   * {@link #elements} from `base` to `end`.
   */
  #functionForm(
    region: number,
    offset: number,
    environment: number,
    name: string,
    base: number,
    end: number,
  ): string {
    const reader = this.#reader;
    const args = this.#arguments(name, base, end);
    const distinct = reader.boolean(region, offset, environment, CALL.distinct) ? 'DISTINCT ' : '';
    // A function name is a bare word; ClickHouse quotes one that is not.
    let out = functionNameText(name);
    const parameters = this.#list(region, offset, environment, CALL.parameters, this.expression);
    if (parameters !== undefined) {
      out += `(${parameters.join(', ')})`;
    }
    out += `(${distinct}${args})`;
    const nulls = reader.string(region, offset, environment, CALL.nulls);
    if (nulls !== undefined) {
      out += ` ${nulls.toUpperCase()} NULLS`;
    }
    const filter = this.#field(region, offset, environment, CALL.filter, this.expression);
    if (filter !== undefined) {
      out += ` FILTER (WHERE ${filter})`;
    }
    return out;
  }

  /** The tag of the argument at `index` of the arguments that start at `base` of {@link #elements}. */
  #argumentTag(base: number, index: number): number {
    const at = base + index * 3;
    return this.#reader.tag(this.#elements[at]!, astPayload(this.#elements[at + 1]!));
  }

  /** The argument at `index` as an operand; see {@link operand}. */
  #argumentOperand(base: number, index: number, priority: number): string {
    const elements = this.#elements;
    const at = base + index * 3;
    return this.operand(elements[at]!, astPayload(elements[at + 1]!), elements[at + 2]!, priority);
  }

  /** The text of the argument at `index`. */
  #argumentExpression(base: number, index: number): string {
    const elements = this.#elements;
    const at = base + index * 3;
    return this.expression(elements[at]!, astPayload(elements[at + 1]!), elements[at + 2]!);
  }

  /** The string in field `field` of the argument at `index`. */
  #argumentText(base: number, index: number, field: number): string {
    const elements = this.#elements;
    const at = base + index * 3;
    return this.#text(elements[at]!, astPayload(elements[at + 1]!), elements[at + 2]!, field);
  }

  /**
   * The operator spelling of a call named `name` that is flagged as an
   * operator and has no window, parameters or filter, or `undefined` when
   * the name has none for this arity. The arguments are the elements of
   * {@link #elements} from `base` to `end`.
   */
  #operatorForm(name: string, base: number, end: number): string | undefined {
    const count = (end - base) / 3;
    switch (name) {
      case 'arrayElement':
        return count === 2
          ? `${this.#argumentOperand(base, 0, POSTFIX_PRIORITY)}[${this.#argumentExpression(base, 1)}]`
          : undefined;
      case 'tupleElement': {
        if (count !== 2) {
          return undefined;
        }
        const tag = this.#argumentTag(base, 1);
        if (tag === T.number) {
          return `${this.#argumentOperand(base, 0, POSTFIX_PRIORITY)}.${this.#argumentText(base, 1, NUMBER.text)}`;
        }
        if (tag === T.string) {
          const field = stringValue({ string: { text: this.#argumentText(base, 1, STRING.text) } });
          if (IDENTIFIER_SHAPE.test(field)) {
            return `${this.#argumentOperand(base, 0, POSTFIX_PRIORITY)}.${field}`;
          }
        }
        if (tag === AST_PARAMETER) {
          // A parameter record that prints as a literal reads as the literal it prints.
          const index = this.#argumentLiteral(base, 1, true);
          if (index !== undefined) {
            return `${this.#argumentOperand(base, 0, POSTFIX_PRIORITY)}.${index}`;
          }
          const field = this.#argumentLiteral(base, 1, false);
          if (field !== undefined && IDENTIFIER_SHAPE.test(field)) {
            return `${this.#argumentOperand(base, 0, POSTFIX_PRIORITY)}.${field}`;
          }
        }
        return undefined;
      }
      case 'if':
        return count === 3
          ? `${this.#argumentOperand(base, 0, CONDITIONAL_PRIORITY)} ? ${this.#argumentOperand(base, 1, CONDITIONAL_PRIORITY)} : ${this.#argumentOperand(base, 2, CONDITIONAL_PRIORITY)}`
          : undefined;
      case 'exists':
        return count === 1 && this.#argumentTag(base, 0) === T.subquery
          ? `EXISTS ${this.#argumentExpression(base, 0)}`
          : undefined;
      default:
        break;
    }
    const unary = unaryOperator(name);
    if (unary !== undefined && count === 1) {
      // One above the operator's own priority: an operand at the same
      // priority (`-(ts AT TIME ZONE 'UTC')`) keeps its parentheses.
      const operand = this.#argumentOperand(base, 0, unary.priority + 1);
      // The text of a plan holds no value, so a number placeholder is
      // parenthesized as a negative number is: `-{qp0:Float64}` sent with
      // the value `-1` would read as a comment.
      return this.#argumentNumberPlaceholder(base, 0) && !unary.keyword
        ? `${unary.spelling}(${operand})`
        : prefixOperatorText(unary, operand);
    }
    const binary = binaryOperator(name);
    if (binary === undefined) {
      return undefined;
    }
    if (binary.arity === 1 && count === 1) {
      // `IS NULL` and its family follow their operand.
      return `${this.#argumentOperand(base, 0, binary.priority)} ${binary.spelling}`;
    }
    if (LIKE_FUNCTIONS.has(name) && count === 3) {
      const escape = this.#argumentTag(base, 2);
      if (escape === T.string || escape === T.param || escape === AST_PARAMETER) {
        return `${this.#argumentOperand(base, 0, binary.priority)} ${binary.spelling} ${this.#argumentOperand(base, 1, binary.priority + 1)} ESCAPE ${this.#argumentExpression(base, 2)}`;
      }
    }
    if (count === 2 || (count > 2 && MERGEABLE_FUNCTIONS.has(name))) {
      let out = '';
      for (let index = 0; index < count; index++) {
        if (index > 0) {
          out += ` ${binary.spelling} `;
        }
        out +=
          (index === 1 && IN_FUNCTIONS.has(name) && this.#argumentTag(base, 1) === T.tuple
            ? this.#soleSetItem(base)
            : undefined) ??
          this.#argumentOperand(base, index, infixOperandPriority(name, binary, index));
      }
      return out;
    }
    return undefined;
  }

  /**
   * The set of an `IN` whose second argument, a tuple, holds one item:
   * `(1)`, which is how ClickHouse writes a one-element set. `(1,)` is read
   * the same way but is not what anyone wrote. Returns `undefined` for a
   * tuple of another length.
   */
  #soleSetItem(base: number): string | undefined {
    const reader = this.#reader;
    const elements = this.#elements;
    const at = base + 3;
    const list = reader.value(
      elements[at]!,
      astPayload(elements[at + 1]!),
      elements[at + 2]!,
      TUPLE.items,
    );
    const items = this.#read(reader.region, reader.environment, list);
    const text =
      elements.length - items === 3
        ? `(${this.expression(elements[items]!, astPayload(elements[items + 1]!), elements[items + 2]!)})`
        : undefined;
    elements.length = items;
    return text;
  }
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.length === 0 ? line : INDENT + line))
    .join('\n');
}
