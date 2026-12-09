import type { ASTFragment, ASTFragmentPlaceholder } from '@noemata/sql/ast/ast_fragment.ts';
import type { KeptBodyValue } from '@noemata/sql/ast/kept_ast.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import {
  astItemTag,
  astListElement,
  astListLength,
  astRecordField,
  astRecordMask,
} from '@noemata/sql/ast/ast_items.ts';
import {
  AST_FLAG_PARAMETER,
  AST_LIST_KIND,
  AST_RECORD,
  AST_STRING,
  AST_TRUE,
  astKind,
  astPayload,
} from '@noemata/sql/ast/ast_words.ts';
import type { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { literalSlotType, literalSlotValue } from '@noemata/sql/compile/literal_slots.ts';
import type { ComposedLevel, StatementASTOptions } from '@noemata/sql/composed_statement.ts';
import { heldLevel } from '@noemata/sql/held_level.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import { NodeContext } from '@noemata/sql/node_context.ts';
import { NodeKinds } from '@noemata/sql/node_kinds.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { QueryListNode } from '@noemata/sql/query_list_node.ts';
import {
  isLiteralNode,
  isParsedText,
  isQueryNode,
  q,
  QueryIdentifierNode,
  type LevelParameters,
  type QueryMacroNode,
  type QueryNode,
  type QuerySyntaxNode,
} from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import type { QueryNodeVisitor } from '@noemata/sql/query_node_visitor.ts';
import { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import type { QueryTemplate } from '@noemata/sql/query_template.ts';
import { QueryTemplateError } from '@noemata/sql/query_template_error.ts';
import {
  isContextSlotValue,
  type SlotBinding,
  type SlotTypes,
  type TemplateValue,
} from '@noemata/sql/query_template_slot.ts';
import { AST_TAG, CALL, PARAM, RAW, RAW_PLACEHOLDER, ROWS } from '../../artifacts/ast_tags.ts';
import { SlotValueNeededError, UnkeptBodyError } from './ast_compose_errors.ts';
import { callFlags, writeRaw } from './ast_encode.ts';
import { AST_FLAG_POSITION_NAME, AST_FLAG_SUBQUERY, AST_FLAG_WINDOW } from './ast_flags.ts';
import { parameterName } from './ast_parameters.ts';
import { macroExpansion } from './expand_macro.ts';
import { CLICKHOUSE_TYPE_NAMES } from './logical_type_names.ts';
import { LoweringError } from './lowering_error.ts';
import { scanPlaceholders, type Placeholder } from './placeholders.ts';
import { readSyntaxFragment } from './syntax_trees.ts';
import { clickhouseTextFacts } from './text_facts.ts';

/**
 * The state of composing one statement AST from query nodes, and the reads
 * that every position shares. `ast_compose_expressions.ts` and
 * `ast_compose_statements.ts` hold the mapping from each node kind to
 * records.
 *
 * A function that composes a node returns the value word of what it wrote
 * into the statement's fragment, and sets {@link ASTComposer.form} to what a
 * parent needs to know about it.
 *
 * A text leaf that is used whole and a closed interned node contribute a
 * reference to the fragment they keep ({@link ASTComposer.leafWhole},
 * {@link ASTComposer.keptNode}). Neither the text nor the structural hash of
 * a statement depends on which of its parts keep a fragment:
 *
 * - A reference has the hash of the fragment it names, which is the hash of
 *   the records that the same node composes into the statement's fragment.
 * - Names are bound in one way. A text leaf that is used whole is always a
 *   fragment of its own: the one the table of its syntax keeps, or a copy
 *   in the region of the statement of the fragment on the syntax instance. A leaf with values, and a leaf under a level
 *   scope that renames its placeholders, is a binding record over that
 *   fragment ({@link ASTComposer.leafWhole}), and never a copy with the
 *   names applied. A closed node below such a scope is written into the
 *   statement, so the bindings are around its leaves in every build.
 *
 * A fragment is written into the region of the statement first and copied
 * into the kept region of a table only when its owner keeps it, so a kept
 * region holds no fragment that no owner keeps.
 *
 * An invocation of a template, in an expression, a select item or a
 * statement position, and a macro compose as a composition record over the
 * fragment of the template's prepared body, which holds a hole for each slot
 * ({@link ASTComposer.composition}). Whether a template composes this way
 * follows from the template, and whether one use does from the use, so the
 * text does not depend on whether its body fragment is kept either.
 *
 * @module
 */

/** Composes `node`, read in `context`, and returns its value word. */
export type ElementComposer = (
  node: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
) => number;

/** What a parent reads about the value its child composed last. */
export const FORM = {
  /** A value whose parent needs no detail. */
  other: 0,
  /**
   * An `and` or `or` operator call without a window, a filter or
   * parameters, written here, read from text or referenced:
   * {@link ASTComposer.chainName} is its name. A parent of the same name
   * chains it, and the printer then folds it into the parent.
   */
  logical: 1,
  /** A `subquery` record. */
  subquery: 2,
  /** A select, written here or read from text. */
  select: 3,
  /** A set operation, written here, read from text or referenced. */
  set_operation: 4,
  /** Text printed as written. */
  raw: 5,
  /**
   * A derived table without an alias. {@link ASTComposer.derived} is the
   * record of one written in this fragment, which the printer names when a
   * join holds it. One read from text with `FINAL` or `SAMPLE` sets
   * `derived` to `0`, and a join refuses it.
   */
  derived: 6,
  /** A join or an array join. */
  join: 7,
  /**
   * A call in function form, written in this fragment or read from text.
   * {@link ASTComposer.chainName} is the name of an operator call that has
   * a window, a filter or parameters, and `''` for any other call.
   */
  call: 8,
  /**
   * A hole of the prepared body being written ({@link ASTComposer.hole}).
   * The value is not known, so a parent whose record depends on the form of
   * this child calls {@link ASTComposer.slotValueNeeded}.
   */
  hole: 9,
} as const;

/**
 * The position of a hole of a prepared body, which says what an invocation
 * composes the argument for the hole as: an expression, one select item, the
 * elements of a list of select items, a relation, a statement, a name such
 * as an alias, the `rows` record of a `LIMIT` over a count, the `GROUP BY`
 * of a clause, or the elements of a list of expressions, of sorts or of
 * `GROUP BY` items. A slot has one position in a body. A value that the body
 * fixes, such as a value of a text leaf, is a hole after the template's
 * slots whose argument is its position in the statement: the integer that a
 * binding of a leaf's name reads, or a parameter record.
 *
 * The argument of a hole for an optional slot that a use binds no value to
 * is absent, so a field that holds the hole reads as an absent field. The
 * argument of a hole for the elements of a list is the list of the composed
 * elements, which a reader splices into the list that holds the hole, and
 * absent for no element: a field whose list is the one hole reads as absent.
 */
export const HOLE = {
  expression: 1,
  select_item: 2,
  select_items: 3,
  relation: 4,
  statement: 5,
  name: 6,
  rows: 7,
  group_by: 8,
  expressions: 9,
  sorts: 10,
  group_items: 11,
  value_position: 12,
  value_parameter: 13,
} as const;

/** The position of a list that holds no hole: a slot of the body in the list throws. */
export const NO_HOLE = 0;

/** The composers of the arguments of a composition, by the position of their holes ({@link HOLE}). */
export interface HoleComposers {
  readonly expression: ElementComposer;
  readonly select_item: ElementComposer;
  readonly relation: ElementComposer;
  readonly statement: ElementComposer;
  readonly group_by: ElementComposer;
  readonly sort: ElementComposer;
  readonly group_item: ElementComposer;
  /**
   * Whether the value `value` of `slot`, read in `context`, composes into a
   * record of the body other than the argument of the slot's hole, such as
   * a `GROUP BY` whose sole element adds `WITH ROLLUP` to its select: a use
   * that binds it composes inline.
   */
  readonly inline: (
    slot: QuerySlotNode,
    value: SlotBinding,
    composer: ASTComposer,
    context: NodeContext,
  ) => boolean;
}

/** What a sole `GROUP BY` element or a sole sort adds to its select; see {@link ASTComposer.sole}. */
export const SOLE = { plain: 0, rollup: 1, cube: 2, order_by_all: 3 } as const;

/** What a statement is composed with: `StatementASTOptions` without the region of the statement's fragment. */
export type ComposeOptions = Omit<StatementASTOptions, 'region'>;

/** The dialect name under which a node, a syntax and a template keep a ClickHouse fragment. */
const DIALECT = 'clickhouse';

const NO_TABLES: readonly string[] = [];
const NO_VALUES: readonly KeptBodyValue[] = [];
const NO_PLACEHOLDERS: readonly ASTFragmentPlaceholder[] = [];
/** The scan that `QuerySyntax.placeholders` runs for this dialect, as the dialect's own `syntaxPlaceholders` does. */
const PLACEHOLDER_SCAN = { scanPlaceholders };

/**
 * The regions that one statement reads and the interning tables it is open
 * on. A statement counts as open on a table from its first reference to a
 * kept fragment of that table until {@link close}, so a release of the table
 * frees no chunk that the statement can read.
 */
export class StatementUses {
  /** The region of the statement's own fragment, then each kept region the statement references, once. */
  readonly regions: ASTRegion[];
  /** The tables other than the process table whose kept region is in {@link regions}. */
  readonly #tables: QueryInterningTable[] = [];
  /** The token of the open statement on each table of {@link #tables}. */
  readonly #tokens: number[] = [];

  constructor(region: ASTRegion) {
    this.regions = [region];
  }

  /**
   * Records a reference to a kept fragment of `table`. With `chain`, the
   * fragment can reference fragments of the tables above `table`, so their
   * kept regions are listed too.
   */
  use(table: QueryInterningTable, chain: boolean): void {
    for (let at: QueryInterningTable | null = table; at !== null; at = chain ? at.parent : null) {
      const region = at.astRegion;
      if (region === null || this.regions.includes(region)) {
        continue;
      }
      this.regions.push(region);
      // The process table frees no chunk, so a statement is not counted on it.
      if (at.parent !== null) {
        this.#tables.push(at);
        this.#tokens.push(at.openStatement());
      }
    }
  }

  /** Closes the statement on each table it is open on. */
  close(): void {
    const tokens = this.#tokens;
    for (let index = 0; index < tokens.length; index++) {
      this.#tables[index]!.closeStatement(tokens[index]!);
    }
    tokens.length = 0;
  }

  /**
   * Counts the statement as open again on each table that it references a
   * kept fragment of, until the result is disposed: for an execution of a
   * statement whose composition was closed while its fragments stay kept.
   */
  reopen(): Disposable {
    const tables = this.#tables;
    const tokens = tables.map((table) => table.openStatement());
    return {
      [Symbol.dispose]: () => {
        for (let index = 0; index < tables.length; index++) {
          tables[index]!.closeStatement(tokens[index]!);
        }
        tokens.length = 0;
      },
    };
  }
}

/** The type of a template whose slot types and body position a composer does not read. */
type AnyTemplate = QueryTemplate<SlotTypes, TemplateValue>;

/** The fragment of a template's prepared body, kept or written for one statement, with its holes. */
interface BodyFragment {
  readonly fragment: ASTFragment;
  /** The index of each slot that the fragment holds a hole for, in ascending order. */
  readonly holes: readonly number[];
  /** The position of each hole of {@link holes}, one of {@link HOLE}. */
  readonly kinds: readonly number[];
  /** The values that the body fixes, for the holes after the template's slots (`KeptBodyAST.values`). */
  readonly values: readonly KeptBodyValue[];
}

/** A node to compose into a kept fragment, with the composer of that fragment. */
interface KeptComposition {
  composer: ASTComposer;
  node: QueryNode;
  compose: ElementComposer;
}

function writeKeptNode(_writer: ASTWriter, kept: KeptComposition): number {
  return kept.compose(kept.node, kept.composer, NodeContext.empty);
}

/** The placeholders that the `raw` record of a parse holds, read from the list at `list` of `region`. */
function rawPlaceholders(region: ASTRegion, list: number): Placeholder[] {
  const length = astListLength(region, list);
  const placeholders: Placeholder[] = [];
  for (let index = 0; index < length; index++) {
    const record = astPayload(astListElement(region, list, index));
    placeholders.push({
      name: region.text(astPayload(astRecordField(region, record, RAW_PLACEHOLDER.name))),
      type: region.text(astPayload(astRecordField(region, record, RAW_PLACEHOLDER.type))),
      start: astPayload(astRecordField(region, record, RAW_PLACEHOLDER.start)),
      end: astPayload(astRecordField(region, record, RAW_PLACEHOLDER.end)),
    });
  }
  return placeholders;
}

/** The text of a `raw` record with what a scan of it found; `undefined` for text without a brace. */
interface ScannedText {
  sql: string;
  placeholders: readonly Placeholder[] | undefined;
}

function writeScannedText(writer: ASTWriter, text: ScannedText): number {
  return writeRaw(writer, text.sql, text.placeholders);
}

/**
 * The parameter scope of `context` when it renames a name: a placeholder of
 * a referenced fragment that the scope lists reads as its name with the
 * scope's suffix (`NodeContext.lookupParameter`).
 */
function renamingScope(context: NodeContext): LevelParameters | undefined {
  if (context.frame === null) {
    return undefined;
  }
  const scope = context.parameterScope();
  return scope === undefined || scope.suffix === '' || scope.names.length === 0 ? undefined : scope;
}

/** The declared type of the placeholder `name` of the text of `leaf`, or `null` when the text reads no such placeholder. */
function leafType(leaf: QuerySyntaxNode, name: string): string | null {
  for (const placeholder of leaf.body.syntax.placeholders(DIALECT, PLACEHOLDER_SCAN)) {
    if (placeholder.name === name) {
      return placeholder.type;
    }
  }
  return null;
}

/** The name that `name` reads as under the renaming scope `scope`; see {@link renamingScope}. */
function renamed(scope: LevelParameters | undefined, name: string): string {
  return scope !== undefined && scope.names.includes(name) ? name + scope.suffix : name;
}

/** Writes a copy of `fragment` as the fragment being written; see `ASTWriter.copy`. */
function writeCopy(writer: ASTWriter, fragment: ASTFragment): number {
  return writer.copy(fragment);
}

/**
 * Whether `table` is `from` or a table above it: a fragment of the kept
 * region of `from` can then reference a fragment that `table` keeps.
 */
function inChain(from: QueryInterningTable, table: QueryInterningTable): boolean {
  for (let at: QueryInterningTable | null = from; at !== null; at = at.parent) {
    if (at === table) {
      return true;
    }
  }
  return false;
}

/** The table of the chain of `chain` whose kept region is `region`, or `null` when the chain has none. */
function keeperOf(chain: QueryInterningTable, region: ASTRegion): QueryInterningTable | null {
  for (let table: QueryInterningTable | null = chain; table !== null; table = table.parent) {
    if (table.astRegion === region) {
      return table;
    }
  }
  return null;
}

/** A prepared body to write with holes, with the composer of its fragment. */
interface BodyComposition {
  composer: ASTComposer;
  body: QueryNode;
  compose: ElementComposer;
}

function writeBody(_writer: ASTWriter, written: BodyComposition): number {
  return written.compose(written.body, written.composer, NodeContext.empty);
}

/** A body fragment whose placeholders a level scope renames. */
interface RenamedBody {
  fragment: ASTFragment;
  scope: LevelParameters;
}

/** A binding of `renamed.fragment` in which each name of the scope reads as its name with the scope's suffix. */
function writeRenamedBody(writer: ASTWriter, renamed: RenamedBody): number {
  const { names, suffix } = renamed.scope;
  const pairs = writer.list(names.length * 2);
  let at = 0;
  for (const name of names) {
    writer.element(pairs, at++, writer.string(name));
    writer.element(pairs, at++, writer.string(name + suffix));
  }
  return writer.binding(renamed.fragment, pairs);
}

export class ASTComposer {
  /** The writer of the fragment that the statement is composed into. */
  readonly writer: ASTWriter;
  readonly options: ComposeOptions;
  /** The regions and tables of the statement that this composer writes a fragment of. */
  readonly uses: StatementUses;
  /**
   * The interning table whose kept region takes a copy of the fragment that
   * the composer writes, and `null` for a composer whose fragment stays in
   * the region of the statement. Every composer writes into the region of
   * the statement. A fragment that a table keeps outlives the statement, so
   * it holds no value of the statement and references only fragments that a
   * table of the chain of this table keeps.
   */
  readonly table: QueryInterningTable | null;
  /**
   * The template whose prepared body the composer writes: a slot of this
   * template in an expression position is written as a hole ({@link hole}).
   * `null` for a composer that writes a statement or the fragment of a
   * closed node, where a slot reads as the value its invocation binds.
   */
  readonly body: AnyTemplate | null;
  /**
   * The position ({@link HOLE}) of each slot that {@link hole} wrote a hole
   * for, by slot index; created with the first hole.
   */
  #holes: number[] | undefined;
  /** The context that {@link slotValue} and {@link soleElement} read their result in. */
  valueContext: NodeContext = NodeContext.empty;
  /** The element that {@link soleElement} found first. */
  #sole: QueryNode | undefined;
  /** The number of elements other than list slots of the body that {@link holdsList} counted last. */
  #listOthers = 0;
  /** The values that the prepared body being written fixes, by hole after the template's slots; created with the first. */
  #values: KeptBodyValue[] | undefined;
  /**
   * The value of each position of the statement's parameter list. A position
   * that {@link position} left unused holds `undefined`, and no record names it.
   */
  readonly parameters: unknown[] = [];
  /**
   * The name of each position of {@link parameters} that a `text` hole reads (`StatementHole`),
   * or `null` for a position that a parameter record or a `qpN` placeholder
   * reads. A position has a name when its value belongs to text that the
   * lexer cannot read: the text keeps the placeholder as written, so the
   * value stays under the name the leaf gives it.
   */
  readonly names: (string | null)[] = [];
  /**
   * The declared type text of each position of {@link parameters}, or
   * `null` for a value that no record declares a type for: a value of a
   * text leaf that no placeholder of the text reads, a position that a
   * reservation leaves unused, and a value under a name beside the
   * statement.
   */
  readonly types: (string | null)[] = [];
  /**
   * The positions whose `qpN` name a placeholder without a value in the
   * tree has: a placeholder node, a slot placeholder, or a placeholder of
   * text. Such a placeholder reads its value beside the statement, so a
   * value of the tree must not take that position; see {@link collides}.
   */
  #reserved: number[] | undefined;
  /** The fragment that the last {@link readLeaf} read. */
  #leafFragment!: ASTFragment;
  /** The region of the fragment that the last {@link readLeaf} read. */
  leafRegion!: ASTRegion;
  /** The root value word of the fragment that the last {@link readLeaf} read. */
  leafRoot = 0;
  /** The values of the text leaf that is being copied or written as text, by placeholder name. */
  #leafParameters: Readonly<Record<string, unknown>> | undefined;
  /** The context that the leaf being copied or written as text is read in when a level scopes its names, and otherwise `null`. */
  #leafContext: NodeContext | null = null;
  /**
   * The position that each name of {@link #leafParameters} took during one
   * copy of a leaf or one {@link writtenLeaf} call: a name takes one position
   * however often the text holds it. Created with the first position of a
   * copy, and each copy starts without it.
   */
  #leafPositions: Map<string, number> | undefined;
  /** What the value composed last is, one of {@link FORM}. A parent reads it right after it composes one child. */
  form: number = FORM.other;
  /** The operator name that `FORM.logical` and `FORM.call` report. */
  chainName = '';
  /** The record of the derived table that `FORM.derived` reports, or `0` for one read from text. */
  derived = 0;
  /**
   * What the `GROUP BY` clause or the sole sort composed last is, one of
   * {@link SOLE}. A composer of the clause sets it as its last step, and the
   * select reads it before it composes anything else.
   */
  sole: number = SOLE.plain;
  /** The nested levels with a context, by mark index; created with the first one. */
  levels: ComposedLevel[] | undefined;
  /** Statements being composed; the root level is not marked. */
  statementDepth = 0;
  /** The alias an aliased relation passes to the relation it names. */
  pendingAlias: string | null = null;
  /** The tables that the fragment being written reads, without the CTE names in scope; created with the first. */
  #tables: Set<string> | undefined;
  /** The names that the CTEs of each select being composed bind, the innermost select last. */
  readonly #scopes: ReadonlySet<string>[] = [];
  /** The column aliases that go with {@link pendingAlias}. */
  pendingColumns: string[] | undefined;
  /**
   * The declared type of each named parameter that the fragment being
   * written reads and that no composition inside it binds, by name, in the
   * order of first occurrence; created with the first. It lists the names
   * of the records this composer writes and of the fragments it references
   * (`ASTFragment.placeholders`).
   */
  #free: Map<string, string> | undefined;

  constructor(
    writer: ASTWriter,
    options: ComposeOptions,
    uses: StatementUses,
    table: QueryInterningTable | null,
    body: AnyTemplate | null,
  ) {
    this.writer = writer;
    this.options = options;
    this.uses = uses;
    this.table = table;
    this.body = body;
  }

  /**
   * Whether the composer writes a fragment that a table keeps a copy of: it
   * then writes the closed nodes below into the same fragment, and
   * references only the fragments of text leaves and of template bodies
   * that a table of the chain keeps.
   */
  get kept(): boolean {
    return this.table !== null;
  }

  /**
   * The tables that the fragment being written reads, without the names of
   * the CTEs in scope: the identifiers and table function tables of its
   * relations, the tables of its text leaves, and the tables of the kept
   * fragments it references (`ASTFragment.readTables`).
   */
  get readTables(): readonly string[] {
    return this.#tables === undefined ? NO_TABLES : [...this.#tables];
  }

  /** The named parameters that the fragment being written leaves free; see `ASTFragment.placeholders`. */
  get placeholders(): readonly ASTFragmentPlaceholder[] {
    const free = this.#free;
    if (free === undefined) {
      return NO_PLACEHOLDERS;
    }
    const placeholders: ASTFragmentPlaceholder[] = [];
    for (const [name, type] of free) {
      placeholders.push({ name, type });
    }
    return placeholders;
  }

  /** Records that the fragment being written reads the named parameter `name` of type `type` unbound. */
  #leavesFree(name: string, type: string): void {
    const free = (this.#free ??= new Map());
    if (!free.has(name)) {
      free.set(name, type);
    }
  }

  /** Records the free placeholders of `fragment`, referenced in the fragment being written, as `scope` renames them. */
  #referencesFree(
    placeholders: readonly ASTFragmentPlaceholder[],
    scope: LevelParameters | undefined,
  ): void {
    for (const { name, type } of placeholders) {
      this.#leavesFree(renamed(scope, name), type);
    }
  }

  /** Records that the fragment being written reads the table `name`, unless a CTE in scope binds the name. */
  readsTable(name: string): void {
    for (const names of this.#scopes) {
      if (names.has(name)) {
        return;
      }
    }
    (this.#tables ??= new Set()).add(name);
  }

  /**
   * Records the tables of the text of `leaf` (`clickhouseTextFacts`). Text
   * in a relation or a statement position whose facts list no tables reads
   * each name of its tokens that a binding could carry.
   */
  readsText(leaf: QuerySyntaxNode, relation: boolean): void {
    const facts = clickhouseTextFacts(leaf);
    if (facts === undefined) {
      return;
    }
    if (facts.tables !== undefined) {
      for (const name of facts.tables) {
        this.readsTable(name);
      }
    } else if (relation) {
      for (const name of facts.names) {
        // Token facts list punctuation too; a name a binding could carry has a letter, digit or underscore in it.
        if (/[\p{L}\p{N}_]/u.test(name)) {
          this.readsTable(name);
        }
      }
    }
  }

  /** Composes `compose` with `names`, the names of the CTEs of a select, in scope. */
  withCTEs<T>(names: ReadonlySet<string>, compose: () => T): T {
    if (names.size === 0) {
      return compose();
    }
    this.#scopes.push(names);
    try {
      return compose();
    } finally {
      this.#scopes.pop();
    }
  }

  /**
   * The value word of the hole for `slot` in the position `kind`
   * ({@link HOLE}), or `0` when the composer writes no hole for it: it
   * writes no prepared body, or another template declares the slot. Sets
   * {@link form} to `FORM.hole`. A handler calls this for a slot that no
   * entered invocation declares. A slot that the body holds in two positions
   * needs its value ({@link slotValueNeeded}).
   */
  hole(slot: QuerySlotNode, kind: number = HOLE.expression): number {
    if (this.body === null || !this.body.declares(slot)) {
      return 0;
    }
    const { index } = slot.body;
    const holes = (this.#holes ??= []);
    const held = holes[index];
    if (held !== undefined && held !== kind) {
      this.slotValueNeeded();
    }
    holes[index] = kind;
    this.form = FORM.hole;
    this.chainName = '';
    return this.writer.hole(index);
  }

  /** Whether `node` is a slot that the composer writes as a hole. */
  holds(node: unknown): node is QuerySlotNode {
    return this.body !== null && QuerySlotNode.is(node) && this.body.declares(node);
  }

  /**
   * Throws `SlotValueNeededError`: the record being written depends on the
   * value of a slot that the composer writes as a hole, so the prepared body
   * has no fragment with holes.
   */
  slotValueNeeded(): never {
    throw new SlotValueNeededError();
  }

  /**
   * The node that the slot `node` reads as in `context`: the value of the
   * innermost entered invocation that declares it, read through further
   * slots. Sets {@link valueContext} to the context that node is read in.
   * A slot that no entered invocation declares, and a slot bound to a list
   * or a context, is returned as it is.
   */
  slotValue(node: QueryNode, context: NodeContext): QueryNode {
    while (QuerySlotNode.is(node)) {
      const declaring = context.declaring(node);
      if (declaring === undefined) {
        break;
      }
      const value = declaring.arguments[node.body.index];
      if (!isQueryNode(value) || QueryListNode.is(value)) {
        break;
      }
      context = context.valueContext(declaring);
      node = value;
    }
    this.valueContext = context;
    return node;
  }

  /** `visitor`'s handler for `node`; a parsed text leaf goes to the `syntax` handler. */
  visit(
    node: QueryNode,
    visitor: QueryNodeVisitor<number, ASTComposer>,
    context: NodeContext,
  ): number {
    return isParsedText(node)
      ? visitor.syntax(node, this, context)
      : node.visit(visitor, this, context);
  }

  /** Composes the node `node` reads as in `context`, in the context that node is read in. */
  readIn(node: QueryNode, context: NodeContext, compose: ElementComposer): number {
    const read = context.read(node);
    if (QuerySlotNode.is(read.node)) {
      throw unbound();
    }
    return compose(read.node, this, read.environment);
  }

  /** Composes `node` with `compose`; a node that reads as another node, other than a parsed text leaf, is read first. */
  composeAs(node: QueryNode, context: NodeContext, compose: ElementComposer): number {
    return !node.readsThrough || isParsedText(node)
      ? compose(node, this, context)
      : this.readIn(node, context, compose);
  }

  /** Composes `node`, reading a slot's value or an invocation's body first. */
  composeRead(node: QueryNode, context: NodeContext, compose: ElementComposer): number {
    return QuerySlotNode.is(node) || QueryInvocationNode.is(node)
      ? this.readIn(node, context, compose)
      : compose(node, this, context);
  }

  /** Composes `macro` with `compose` as its expansion: the prepared body read with the macro's operands. */
  macro(macro: QueryMacroNode, context: NodeContext, compose: ElementComposer): number {
    const expansion = macroExpansion(macro.body);
    return compose(expansion.body, this, expansion.enter(macro.body, context));
  }

  /**
   * Appends to `out` the word `compose` returns for each element of the list
   * `value`, in source order. A list slot, as the whole list or as an
   * element, contributes the elements of its value, each composed in the
   * context the value is read in. In a prepared body a list slot of the body
   * contributes its hole in the position `kind` ({@link HOLE}), whose
   * argument is the list of its elements; a list of the position
   * {@link NO_HOLE} has no hole.
   */
  each(
    value: unknown,
    context: NodeContext,
    compose: ElementComposer,
    out: number[],
    kind: number,
  ): void {
    if (QuerySlotNode.is(value)) {
      const declaring = context.declaring(value);
      if (declaring === undefined) {
        const hole = kind === NO_HOLE ? 0 : this.hole(value, kind);
        if (hole === 0) {
          throw unbound();
        }
        out.push(hole);
        return;
      }
      this.each(
        declaring.arguments[value.body.index],
        context.valueContext(declaring),
        compose,
        out,
        kind,
      );
      return;
    }
    if (value === undefined) {
      return;
    }
    const elements = QueryListNode.elementsOf(value);
    if (elements === undefined) {
      throw new LoweringError('a list slot is bound to a value that is not a list');
    }
    for (const element of elements) {
      if (isListSlot(element)) {
        this.each(element, context, compose, out, kind);
      } else {
        out.push(compose(element, this, context));
      }
    }
  }

  /**
   * The list word of the select items `value`, each composed with `compose`,
   * as {@link list} composes it. In a prepared body a list slot of the body,
   * as the whole list or as an element, is a hole whose argument is the list
   * of its items ({@link HOLE}`.select_items`), which a reader splices into
   * the list.
   */
  items(value: unknown, context: NodeContext, compose: ElementComposer): number {
    const out: number[] = [];
    this.#items(value, context, compose, out);
    return this.listOf(out);
  }

  #items(value: unknown, context: NodeContext, compose: ElementComposer, out: number[]): void {
    if (QuerySlotNode.is(value)) {
      const declaring = context.declaring(value);
      if (declaring === undefined) {
        const hole = this.hole(value, HOLE.select_items);
        if (hole === 0) {
          throw unbound();
        }
        out.push(hole);
        return;
      }
      this.#items(
        declaring.arguments[value.body.index],
        context.valueContext(declaring),
        compose,
        out,
      );
      return;
    }
    if (value === undefined) {
      return;
    }
    const elements = QueryListNode.elementsOf(value);
    if (elements === undefined) {
      throw new LoweringError('a list slot is bound to a value that is not a list');
    }
    for (const element of elements) {
      if (isListSlot(element)) {
        this.#items(element, context, compose, out);
      } else {
        out.push(compose(element, this, context));
      }
    }
  }

  /** The words {@link each} appends for `value`. */
  words(value: unknown, context: NodeContext, compose: ElementComposer, kind: number): number[] {
    const out: number[] = [];
    this.each(value, context, compose, out, kind);
    return out;
  }

  /** The list word of the elements of `value`, each composed with `compose`; see {@link each}. */
  list(value: unknown, context: NodeContext, compose: ElementComposer, kind: number): number {
    return this.listOf(this.words(value, context, compose, kind));
  }

  /**
   * The word of a field that holds the list `value`, or `0` for a list
   * without elements, which leaves the field absent. In a prepared body a
   * list that is one list slot of the body is that slot's hole in the
   * position `kind`, whose argument is absent for no element; a list that
   * holds other elements too holds the hole as an element
   * ({@link each}). A list of slots of the body alone can have no element
   * in a use while it holds a hole, so its record depends on the values.
   */
  listWord(value: unknown, context: NodeContext, compose: ElementComposer, kind: number): number {
    if (this.holdsList(value, context)) {
      const others = this.#listOthers;
      const words = this.words(value, context, compose, kind);
      if (others === 0) {
        if (words.length > 1) {
          this.slotValueNeeded();
        }
        return words[0]!;
      }
      return this.listOf(words);
    }
    return this.count(value, context) === 0 ? 0 : this.list(value, context, compose, kind);
  }

  /**
   * Whether the list `value`, read in `context`, holds a list slot of the
   * prepared body being written, as the whole list or as an element, whose
   * value no use knows. Sets {@link #listOthers} to the number of its other
   * elements.
   */
  holdsList(value: unknown, context: NodeContext): boolean {
    this.#listOthers = 0;
    return this.body !== null && this.#listHoles(value, context) > 0;
  }

  /** The number of list slots of the body that `value` holds; counts the other elements in {@link #listOthers}. */
  #listHoles(value: unknown, context: NodeContext): number {
    if (QuerySlotNode.is(value)) {
      const declaring = context.declaring(value);
      if (declaring === undefined) {
        return this.body!.declares(value) ? 1 : 0;
      }
      return this.#listHoles(
        declaring.arguments[value.body.index],
        context.valueContext(declaring),
      );
    }
    const elements = value === undefined ? undefined : QueryListNode.elementsOf(value);
    if (elements === undefined) {
      return 0;
    }
    let holes = 0;
    for (const element of elements) {
      if (isListSlot(element)) {
        holes += this.#listHoles(element, context);
      } else {
        this.#listOthers++;
      }
    }
    return holes;
  }

  /** The number of elements of the list `value` in `context`, as {@link each} visits them, up to two. */
  count(value: unknown, context: NodeContext): number {
    if (QuerySlotNode.is(value)) {
      const declaring = context.declaring(value);
      if (declaring === undefined) {
        throw unbound();
      }
      return this.count(declaring.arguments[value.body.index], context.valueContext(declaring));
    }
    if (value === undefined) {
      return 0;
    }
    const elements = QueryListNode.elementsOf(value);
    if (elements === undefined) {
      throw new LoweringError('a list slot is bound to a value that is not a list');
    }
    let count = 0;
    for (const element of elements) {
      count += isListSlot(element) ? this.count(element, context) : 1;
      if (count > 1) {
        return count;
      }
    }
    return count;
  }

  /**
   * The slot of the prepared body being written that `value` reads as in
   * `context`, through the slots of the entered invocations, or `null` when
   * it reads as another value.
   */
  bodySlot(value: unknown, context: NodeContext): QuerySlotNode | null {
    if (this.body === null) {
      return null;
    }
    while (QuerySlotNode.is(value)) {
      const declaring = context.declaring(value);
      if (declaring === undefined) {
        return this.body.declares(value) ? value : null;
      }
      value = declaring.arguments[value.body.index];
      context = context.valueContext(declaring);
    }
    return null;
  }

  /**
   * Whether the optional field `value` is written in `context`: when it is
   * present, and in a prepared body when it reads as a slot of the body
   * ({@link bodySlot}). The field then holds the slot's hole, which reads as
   * the absent field in a use that binds the slot no value. A record that
   * depends on whether the field is present calls {@link present}.
   */
  writesField<N>(value: N | undefined, context: NodeContext): value is N {
    return this.bodySlot(value, context) !== null || this.present(value, context);
  }

  /**
   * The sole element of the list `value` in `context`, as {@link each}
   * visits the elements, read in {@link valueContext}; `undefined` when the
   * list has no element or more than one, or reads a slot that no entered
   * invocation declares.
   */
  soleElement(value: unknown, context: NodeContext): QueryNode | undefined {
    this.#sole = undefined;
    return this.#soleCount(value, context) === 1 ? this.#sole : undefined;
  }

  /** The number of elements of `value` up to two, or three when it reads an undeclared slot; records the first in {@link #sole}. */
  #soleCount(value: unknown, context: NodeContext): number {
    if (QuerySlotNode.is(value)) {
      const declaring = context.declaring(value);
      if (declaring === undefined) {
        return 3;
      }
      return this.#soleCount(
        declaring.arguments[value.body.index],
        context.valueContext(declaring),
      );
    }
    const elements = value === undefined ? undefined : QueryListNode.elementsOf(value);
    if (elements === undefined) {
      return 0;
    }
    let count = 0;
    for (const element of elements) {
      if (isListSlot(element)) {
        count += this.#soleCount(element, context);
      } else {
        count++;
        if (count === 1) {
          this.#sole = element;
          this.valueContext = context;
        }
      }
      if (count > 1) {
        return count;
      }
    }
    return count;
  }

  /** Whether the optional field `value` is present in `context`; a declared slot is present when its value is. */
  present<N>(value: N | undefined, context: NodeContext): value is N {
    if (value === undefined) {
      return false;
    }
    if (!QuerySlotNode.is(value)) {
      return true;
    }
    const declaring = context.declaring(value);
    if (declaring === undefined) {
      const { types } = value.body;
      // A hole for an optional slot would stand for a field that the record may not hold.
      if (this.body?.declares(value) === true && typeof types === 'object' && 'optional' in types) {
        return this.slotValueNeeded();
      }
      return true;
    }
    return this.present(declaring.arguments[value.body.index], context.valueContext(declaring));
  }

  /**
   * The string word of the name in a binding-name position, such as an
   * alias; in a prepared body, a slot of the body is a hole whose argument
   * is the name ({@link HOLE}`.name`).
   */
  nameWord(node: QueryNode, context: NodeContext): number {
    if (this.holds(node)) {
      const hole = this.hole(node, HOLE.name);
      this.form = FORM.other;
      return hole;
    }
    return this.writer.string(this.name(node, context));
  }

  /** The name in a binding-name position, such as an alias or a CTE name. */
  name(node: QueryNode, context: NodeContext): string {
    const name = this.identifier(node, context);
    if (typeof name !== 'string') {
      throw new LoweringError('a qualified identifier is in a binding-name position');
    }
    return name;
  }

  /** The identifier name or path at this position, reading a bound slot value when present. */
  identifier(node: QueryNode, context: NodeContext): string | string[] {
    const read = node.readsThrough ? context.read(node).node : node;
    if (QuerySlotNode.is(read)) {
      throw unbound();
    }
    if (!QueryIdentifierNode.is(read)) {
      throw new LoweringError(`a ${kindLabel(read)} node is not an identifier`);
    }
    return read.body;
  }

  /**
   * Writes a record of `tag`: `fields` holds pairs of a field index and the
   * field's value word, in field order. A field whose word is `0` is left out.
   */
  record(tag: number, ...fields: number[]): number {
    const writer = this.writer;
    let mask = 0;
    for (let at = 0; at < fields.length; at += 2) {
      if (fields[at + 1] !== 0) {
        mask |= 1 << fields[at]!;
      }
    }
    const record = writer.record(tag, mask);
    for (let at = 0; at < fields.length; at += 2) {
      if (fields[at + 1] !== 0) {
        writer.put(record, fields[at]!, fields[at + 1]!);
      }
    }
    return record;
  }

  /** The list word of `words`. */
  listOf(words: readonly number[]): number {
    const writer = this.writer;
    const list = writer.list(words.length);
    for (let index = 0; index < words.length; index++) {
      writer.element(list, index, words[index]!);
    }
    return list;
  }

  /** The list word of the strings `texts`. */
  strings(texts: readonly string[]): number {
    const writer = this.writer;
    const list = writer.list(texts.length);
    for (let index = 0; index < texts.length; index++) {
      writer.element(list, index, writer.string(texts[index]!));
    }
    return list;
  }

  /**
   * The next position of the statement's parameter list, which holds
   * `value` of the declared type `type`; see {@link types}.
   */
  position(value: unknown, type: string | null): number {
    if (this.body !== null) {
      // A position belongs to one statement; a value that the body fixes is a hole ({@link #valueHole}).
      this.slotValueNeeded();
    }
    const { parameters } = this;
    const outside = this.options.parameters;
    if (outside !== undefined) {
      while (parameterName(parameters.length) in outside) {
        parameters.push(undefined);
        this.names.push(null);
        this.types.push(null);
      }
    }
    this.names.push(null);
    this.types.push(type);
    return parameters.push(value) - 1;
  }

  /**
   * Records that the placeholder `name` holds no value in the tree; see
   * {@link #reserved}. The fragment being written is flagged, so that a
   * statement does not reference it and composes its node again.
   */
  #unbound(name: string): void {
    const position = POSITION_NAME.exec(name);
    if (position !== null) {
      (this.#reserved ??= []).push(Number(position[1]));
      this.writer.flag(AST_FLAG_POSITION_NAME);
    }
  }

  /**
   * When a placeholder without a value in the tree has the `qpN` name of a
   * position that a value of the tree took: the `qpN` names of all such
   * placeholders, and otherwise `undefined`. The statement is then composed
   * again with these names among `ComposeOptions.parameters`, which leaves
   * their positions unused.
   */
  collides(): string[] | undefined {
    const reserved = this.#reserved;
    if (reserved === undefined) {
      return undefined;
    }
    const outside = this.options.parameters;
    const taken = reserved.some(
      (position) =>
        position < this.parameters.length &&
        this.names[position] === null &&
        !(outside !== undefined && parameterName(position) in outside),
    );
    return taken ? reserved.map(parameterName) : undefined;
  }

  /** The position of `value` under the name `name` beside the statement; see {@link names}. */
  named(name: string, value: unknown): number {
    const { names, parameters } = this;
    const held = names.indexOf(name);
    if (held !== -1 && Object.is(parameters[held], value)) {
      return held;
    }
    names.push(name);
    this.types.push(null);
    return parameters.push(value) - 1;
  }

  /**
   * A parameter record for `value`, which takes the next position of the
   * statement's parameter list. In a prepared body the record is the
   * argument of a hole for the value ({@link #valueHole}).
   */
  parameter(value: unknown, type: string): number {
    return this.body !== null
      ? this.#valueHole(value, type, HOLE.value_parameter)
      : this.writer.parameter(this.position(value, type), type, false);
  }

  /**
   * The hole for `value`, which the prepared body being written fixes, read
   * as type `type` in the position `kind`: `HOLE.value_position` for the
   * position that a binding of a name reads, `HOLE.value_parameter` for a
   * parameter record. Its index follows the template's slots, and each use
   * gives the value a position of its statement.
   */
  #valueHole(value: unknown, type: string | null, kind: number): number {
    const values = (this.#values ??= []);
    const index = this.body!.slotNodes.length + values.length;
    values.push({ value, type });
    (this.#holes ??= [])[index] = kind;
    this.form = FORM.other;
    return this.writer.hole(index);
  }

  /** A `param` record: the placeholder `{name:type}`, which reads its value by name beside the statement. */
  placeholder(name: string, type: string): number {
    const writer = this.writer;
    this.#unbound(name);
    this.#leavesFree(name, type);
    writer.flag(AST_FLAG_PARAMETER);
    return this.record(
      AST_TAG.param,
      PARAM.name,
      writer.string(name),
      PARAM.type,
      writer.string(type),
    );
  }

  /**
   * Reads the parse of the text of `leaf` as a fragment, and returns whether
   * the text parses. Sets {@link leafRegion} and {@link leafRoot}, which a
   * caller reads with the item reads of `ast_items.ts`: the fragment is the
   * plain encoding of a parse, so its words are records, lists and values.
   *
   * The fragment is the one that the syntax keeps, written at the one parse
   * of the text (`readSyntaxFragment`): in the kept region of the table that
   * stores the syntax, or in a detached region on the syntax instance.
   */
  readLeaf(leaf: QuerySyntaxNode): boolean {
    const { syntax } = leaf.body;
    this.readsText(leaf, false);
    const fragment = readSyntaxFragment(syntax);
    if (fragment === undefined) {
      return false;
    }
    this.#leafFragment = fragment;
    this.leafRegion = fragment.region;
    this.leafRoot = fragment.root;
    return true;
  }

  /**
   * Copies `word`, a value of the fragment that {@link readLeaf} read for
   * `leaf`, into the fragment being written, as `leaf` reads in `context`: a
   * named parameter with a value on the leaf becomes a parameter record,
   * whose position the value takes when the name is first written, and any
   * other is named as the level it is read in names it
   * (`NodeContext.lookupParameter`). A caller copies the part of a leaf
   * that it writes into a record of its own. A name takes one position in
   * each part. `word` may be `0`.
   */
  leafPart(leaf: QuerySyntaxNode, context: NodeContext, word: number): number {
    this.#beginLeafCopy(leaf, context);
    return this.#copy(this.leafRegion, word);
  }

  /**
   * Copies the fields in `mask` of the record at the root of the fragment
   * that {@link readLeaf} read for `leaf` into the same fields of `record`,
   * a record of the same tag that the caller wrote. The fields are one part
   * as {@link leafPart} copies one: a name takes one position across them.
   */
  leafFields(leaf: QuerySyntaxNode, context: NodeContext, record: number, mask: number): void {
    this.#beginLeafCopy(leaf, context);
    const { writer } = this;
    const region = this.leafRegion;
    const root = astPayload(this.leafRoot);
    for (let field = 0, bits = mask; bits !== 0; field++, bits >>>= 1) {
      if ((bits & 1) !== 0) {
        writer.put(record, field, this.#copy(region, astRecordField(region, root, field)));
      }
    }
  }

  /** Starts one copy from the fragment of `leaf`, read in `context`: no name has a position yet. */
  #beginLeafCopy(leaf: QuerySyntaxNode, context: NodeContext): void {
    this.#leafParameters = leaf.body.parameters;
    this.#leafContext = context.frame === null ? null : context;
    this.#leafPositions = undefined;
  }

  /**
   * Copies the value `word` of `region` into the fragment being written and
   * returns its value word there. `region` holds the plain encoding of a
   * parse. A named parameter and a `raw` record are written as the leaf
   * being copied reads them ({@link #namedParameter}, {@link #renamedRaw}),
   * and the flags of each record are set as the encoder sets them.
   */
  #copy(region: ASTRegion, word: number): number {
    const { writer } = this;
    switch (astKind(word)) {
      case AST_STRING:
        return writer.string(region.text(astPayload(word)));
      case AST_LIST_KIND: {
        const source = astPayload(word);
        const length = astListLength(region, source);
        const list = writer.list(length);
        for (let index = 0; index < length; index++) {
          writer.element(list, index, this.#copy(region, astListElement(region, source, index)));
        }
        return list;
      }
      case AST_RECORD:
        return this.#copyRecord(region, astPayload(word));
      default:
        // The absent word, a boolean and an integer are the same word in every fragment.
        return word;
    }
  }

  #copyRecord(region: ASTRegion, source: number): number {
    const { writer } = this;
    const tag = astItemTag(region, source);
    if (tag === AST_TAG.param || tag === AST_TAG.query_parameter) {
      // Both shapes hold the name and the type at the same field indexes.
      const replaced = this.#namedParameter(
        region.text(astPayload(astRecordField(region, source, PARAM.name))),
        region.text(astPayload(astRecordField(region, source, PARAM.type))),
      );
      if (replaced !== 0) {
        return replaced;
      }
      writer.flag(AST_FLAG_PARAMETER);
    } else if (tag === AST_TAG.raw) {
      const sql = region.text(astPayload(astRecordField(region, source, RAW.sql)));
      const held = astRecordField(region, source, RAW.placeholders);
      return held === 0
        ? writeRaw(writer, sql, undefined)
        : this.#renamedRaw(sql, rawPlaceholders(region, astPayload(held)));
    } else if (tag === AST_TAG.call) {
      const mask = astRecordMask(region, source);
      writer.flag(
        callFlags(
          region.text(astPayload(astRecordField(region, source, CALL.name))),
          astRecordField(region, source, CALL.distinct) === AST_TRUE,
          (mask & (1 << CALL.filter)) !== 0,
          (mask & (1 << CALL.over)) !== 0,
        ),
      );
    } else if (tag === AST_TAG.subquery) {
      writer.flag(AST_FLAG_SUBQUERY);
    } else if (tag === AST_TAG.named_window) {
      writer.flag(AST_FLAG_WINDOW);
    }
    const mask = astRecordMask(region, source);
    const record = writer.record(tag, mask);
    let at = source + 1;
    for (let field = 0, bits = mask; bits !== 0; field++, bits >>>= 1) {
      if ((bits & 1) !== 0) {
        writer.put(record, field, this.#copy(region, region.word(at++)));
      }
    }
    return record;
  }

  /**
   * Gives each value of `leaf`, the leaf being written whole, a position in
   * the order of the leaf's parameter record, when the text holds a brace.
   * {@link #bound} takes the positions of a referenced leaf by the same
   * rule.
   */
  #takeLeafPositions(leaf: QuerySyntaxNode): void {
    const { parameters } = leaf.body;
    if (parameters !== undefined && leaf.text.includes('{')) {
      for (const name in parameters) {
        if (this.body === null) {
          this.#leafPosition(name, leafType(leaf, name));
        } else {
          this.#leafValueHole(name, leafType(leaf, name));
        }
      }
    }
  }

  /**
   * In a prepared body, the index of the hole for the value that the leaf
   * being copied holds for `name` ({@link #valueHole}): a name takes one hole
   * in each part, as it takes one position.
   */
  #leafValueHole(name: string, type: string | null): number {
    let index = this.#leafPositions?.get(name);
    if (index === undefined) {
      index = astPayload(this.#valueHole(this.#leafParameters![name], type, HOLE.value_parameter));
      (this.#leafPositions ??= new Map()).set(name, index);
    }
    return index;
  }

  /**
   * The position of the value that the leaf being written holds for `name`,
   * read as type `type`. A prepared body holds no position
   * ({@link #leafValueHole}).
   */
  #leafPosition(name: string, type: string | null): number {
    if (this.body !== null) {
      this.slotValueNeeded();
    }
    let position = this.#leafPositions?.get(name);
    if (position === undefined) {
      position = this.position(this.#leafParameters![name], type);
      (this.#leafPositions ??= new Map()).set(name, position);
    }
    return position;
  }

  /**
   * The value word to write in place of the `param` or `query_parameter`
   * record of `name` in the leaf that {@link #copy} is copying, or `0`
   * to write the record as the leaf's fragment holds it.
   */
  #namedParameter(name: string, type: string): number {
    const parameters = this.#leafParameters;
    if (parameters !== undefined && name in parameters) {
      return this.body === null
        ? this.writer.parameter(this.#leafPosition(name, type), type, false)
        : this.writer.hole(this.#leafValueHole(name, type));
    }
    const named = this.#leafContext === null ? name : this.#leafContext.lookupParameter(name);
    if (named === name) {
      this.#unbound(name);
      this.#leavesFree(name, type);
      return 0;
    }
    return this.placeholder(named, type);
  }

  /**
   * A `raw` record of `sql`, text of the leaf being written, whose
   * placeholders are `placeholders`. A placeholder with a value on the leaf
   * is renamed to the `qpN` name of the position its value takes, and any
   * other to the name its level gives it. The record holds the placeholders
   * of the text it holds, so one scan of the leaf's text serves both.
   */
  #renamedRaw(sql: string, placeholders: readonly Placeholder[]): number {
    const parameters = this.#leafParameters;
    const context = this.#leafContext;
    let renamed: Placeholder[] | undefined;
    let out = '';
    let at = 0;
    for (let index = 0; index < placeholders.length; index++) {
      const placeholder = placeholders[index]!;
      const { name, type } = placeholder;
      let written: string;
      if (parameters !== undefined && name in parameters) {
        written = parameterName(this.#leafPosition(name, type));
      } else {
        written = context === null ? name : context.lookupParameter(name);
        this.#unbound(written);
        this.#leavesFree(written, type);
      }
      if (written === name && renamed === undefined) {
        continue;
      }
      renamed ??= placeholders.slice(0, index);
      const text =
        written === name ? sql.slice(placeholder.start, placeholder.end) : `{${written}:${type}}`;
      out += sql.slice(at, placeholder.start);
      renamed.push({ name: written, type, start: out.length, end: out.length + text.length });
      out += text;
      at = placeholder.end;
    }
    return renamed === undefined
      ? writeRaw(this.writer, sql, placeholders)
      : writeRaw(this.writer, out + sql.slice(at), renamed);
  }

  /**
   * The table whose kept region holds, or takes, the fragment of the syntax
   * of `leaf` when this composer can reference that fragment, and `null`
   * otherwise: no table stores the syntax, a release dropped it, the table
   * was disposed, or this composer writes a fragment that a table keeps
   * whose chain does not hold the syntax's table.
   */
  #leafTable(leaf: QuerySyntaxNode): QueryInterningTable | null {
    const { syntax } = leaf.body;
    const { table } = syntax;
    if (table === null || !syntax.keepsAST || table.disposed) {
      return null;
    }
    return this.table === null || inChain(this.table, table) ? table : null;
  }

  /**
   * The whole parse of `leaf`, which {@link readLeaf} read, in `context`: a
   * reference to the fragment of the parse, with the names of the leaf
   * bound ({@link #bound}). The fragment is the one that the table of the
   * syntax keeps, or a copy in the region of the statement of the fragment
   * on the syntax instance, which no reference record can name. The copy
   * has the structural hash of the fragment, so a statement over a leaf has
   * one structure whether or not a table keeps the leaf's fragment.
   *
   * The parse is copied into the fragment being written ({@link #copy}), in
   * every build, when the text holds a placeholder with the name of a
   * position (`{qp`), which the composer must see ({@link #reserved}). It
   * is also copied where this composer writes a fragment that a table keeps
   * and cannot reference the leaf's fragment; such a fragment holds no
   * value and is composed outside every level scope, so the copy holds the
   * records of the parse and has the hash of a reference to it.
   */
  leafWhole(leaf: QuerySyntaxNode, context: NodeContext): number {
    if (!leaf.text.includes('{qp')) {
      const fragment = this.#leafFragment;
      if (fragment.region.detached) {
        if (this.table === null) {
          return this.#bound(this.writer.fragment(writeCopy, fragment), leaf, context);
        }
      } else {
        const table = this.#leafTable(leaf);
        if (table !== null) {
          this.uses.use(table, false);
          return this.#bound(fragment, leaf, context);
        }
      }
    }
    this.#beginLeafCopy(leaf, context);
    this.#takeLeafPositions(leaf);
    return this.#copy(this.leafRegion, this.leafRoot);
  }

  /**
   * The text of `leaf`, which does not parse, read in `context`: a
   * reference to a `raw` record of the text, with the names of the leaf
   * bound ({@link #bound}); the printer gives the placeholders the names
   * that the binding lists. The record is a fragment that the syntax keeps
   * when an interning table stores the syntax, and otherwise a fragment
   * written into the region of the statement, as for {@link leafWhole}.
   *
   * The text is written into the fragment being written
   * ({@link writtenLeaf}), in every build, when it holds a placeholder with
   * the name of a position (`{qp`) or a brace in which the lexer finds no
   * placeholder, and where this composer writes a fragment that a table
   * keeps and cannot reference the leaf's fragment. Sets {@link form} to
   * `FORM.raw`.
   */
  rawLeaf(leaf: QuerySyntaxNode, context: NodeContext): number {
    const { text } = leaf;
    if (!text.includes('{qp')) {
      const table = this.#leafTable(leaf);
      const { syntax } = leaf.body;
      let fragment = table === null ? undefined : syntax.keptAST(DIALECT);
      if (fragment === undefined && (table !== null || this.table === null)) {
        const placeholders = text.includes('{') ? scanPlaceholders(text) : undefined;
        if (placeholders === undefined || placeholders.length > 0) {
          const scanned = { sql: text, placeholders };
          if (table === null) {
            fragment = this.writer.fragment(writeScannedText, scanned);
          } else {
            fragment = table.astWriter.fragment(writeScannedText, scanned);
            syntax.keepAST(DIALECT, fragment);
          }
        }
      }
      if (fragment !== undefined) {
        if (table !== null) {
          this.uses.use(table, false);
        }
        this.form = FORM.raw;
        return this.#bound(fragment, leaf, context);
      }
    }
    return this.writtenLeaf(leaf, context);
  }

  /**
   * A `raw` record of the text of `leaf` in the statement's fragment, read
   * in `context`: a placeholder with a value on the leaf is renamed to the
   * `qpN` name of the position its value takes, and any other to the name
   * the level it is read in gives it. Text with a brace in which the lexer
   * finds no placeholder is written as it is, and the values of the leaf
   * keep their names beside the statement ({@link names}). Sets
   * {@link form} to `FORM.raw`.
   */
  writtenLeaf(leaf: QuerySyntaxNode, context: NodeContext): number {
    const { parameters } = leaf.body;
    const { text } = leaf;
    this.form = FORM.raw;
    if (!text.includes('{')) {
      return writeRaw(this.writer, text, undefined);
    }
    const placeholders = scanPlaceholders(text);
    if (parameters !== undefined && placeholders.length === 0) {
      const outside = this.options.parameters;
      for (const name in parameters) {
        if (outside === undefined || !(name in outside)) {
          this.named(name, parameters[name]);
        }
      }
      return writeRaw(this.writer, text, placeholders);
    }
    this.#leafParameters = parameters;
    this.#leafContext = context.frame === null ? null : context;
    this.#leafPositions = undefined;
    this.#takeLeafPositions(leaf);
    const word = this.#renamedRaw(text, placeholders);
    this.#leafPositions = undefined;
    return word;
  }

  /**
   * A reference to `fragment`, the fragment of the text leaf `leaf`, read in
   * `context`. The reference is a binding record when names must be given:
   * each value of `leaf` takes a position of the statement's parameter
   * list, which its name reads; and each name that the level scope of
   * `context` renames reads its new name. This is the one way in which a
   * statement gives names to the placeholders of a text leaf that it uses
   * whole, so the structure of the statement is the same for a fragment
   * that a syntax keeps and for one written into the region of the
   * statement.
   */
  #bound(fragment: ASTFragment, leaf: QuerySyntaxNode, context: NodeContext): number {
    const { writer } = this;
    const flagged = (fragment.flags & AST_FLAG_PARAMETER) !== 0;
    // The rule of `#takeLeafPositions`.
    const parameters = leaf.text.includes('{') ? leaf.body.parameters : undefined;
    const scope = flagged ? renamingScope(context) : undefined;
    if (flagged) {
      for (const { name, type } of leaf.body.syntax.placeholders(DIALECT, PLACEHOLDER_SCAN)) {
        if (parameters === undefined || !(name in parameters)) {
          this.#leavesFree(renamed(scope, name), type);
        }
      }
    }
    if (parameters === undefined && scope === undefined) {
      return writer.reference(fragment);
    }
    if (!flagged) {
      // A brace of the text is no placeholder: the values take their positions and no name reads them.
      for (const name in parameters) {
        this.position(parameters[name], null);
      }
      return writer.reference(fragment);
    }
    let pairs = 0;
    if (parameters !== undefined) {
      for (const _name in parameters) {
        pairs++;
      }
    }
    if (scope !== undefined) {
      for (const name of scope.names) {
        if (parameters === undefined || !(name in parameters)) {
          pairs++;
        }
      }
    }
    const names = writer.list(pairs * 2);
    let at = 0;
    if (parameters !== undefined) {
      for (const name in parameters) {
        writer.element(names, at++, writer.string(name));
        writer.element(
          names,
          at++,
          this.body !== null
            ? this.#valueHole(parameters[name], leafType(leaf, name), HOLE.value_position)
            : writer.integer(this.position(parameters[name], leafType(leaf, name))),
        );
      }
    }
    if (scope !== undefined) {
      for (const name of scope.names) {
        if (parameters === undefined || !(name in parameters)) {
          const renamed = name + scope.suffix;
          // A placeholder of the text that takes the name of a position has no value in the tree.
          if (
            POSITION_NAME.test(renamed) &&
            scanPlaceholders(leaf.text).some((held) => held.name === name)
          ) {
            this.#unbound(renamed);
          }
          writer.element(names, at++, writer.string(name));
          writer.element(names, at++, writer.string(renamed));
        }
      }
    }
    return writer.binding(fragment, names);
  }

  /**
   * A reference to the kept fragment of the closed interned node `node`,
   * read in `context`, or `0` when the node is written into the statement's
   * fragment. `compose` composes the node in its position. The fragment
   * holds the closed subtree of the node; the text leaves below are
   * references to their own fragments. It is composed once, in the region
   * of the statement, and the table that stores the node keeps a copy of it
   * in its kept region (`ASTWriter.copy`), so a kept region takes only
   * fragments that an owner keeps.
   *
   * A reference has the hash of the fragment it names, and the fragment
   * holds the records that the node composes into a statement outside every
   * level scope. The structural hash of a statement therefore does not
   * depend on whether the node keeps a fragment.
   *
   * The node is written into the statement's fragment when
   * - this composer writes a fragment that a table keeps, or the node keeps
   *   none (`QueryNodeBase.keepsAST`);
   * - the chain of `ComposeOptions.interning` does not hold the table that
   *   stores the node, or that table was disposed;
   * - levels are marked and the subtree holds a level with a context, whose
   *   mark index belongs to one statement;
   * - a value below the node took a position, as a literal slot value does
   *   ({@link literalSlotArgument}), the fragment holds a placeholder with
   *   the name of a position ({@link #reserved}), or an invocation below the node
   *   composes over a fragment of one statement (`UnkeptBodyError`): the
   *   node then keeps no fragment and is not composed for keeping again; or
   * - the level scope of `context` renames names and the fragment holds a
   *   named parameter. The names are then bound around the text leaves and
   *   the template bodies below the node ({@link #bound},
   *   {@link composition}), as they are for a node that keeps no fragment.
   */
  keptNode(node: QueryNode, context: NodeContext, compose: ElementComposer): number {
    if (this.kept || !node.keepsAST) {
      return 0;
    }
    if ((node.kinds & NodeKinds.levelContext) !== 0 && this.options.levels) {
      return 0;
    }
    const { interning } = this.options;
    const level = QueryNodeBase.internedLevel(node);
    if (level > interning.level) {
      return 0;
    }
    const table = interning.atLevel(level);
    if (table.disposed) {
      return 0;
    }
    let kept = node.keptAST(DIALECT);
    if (kept === undefined) {
      // A table of another chain can have the node's level.
      if (!table.holds(node)) {
        return 0;
      }
      const { writer } = this;
      const composer = new ASTComposer(writer, KEPT_OPTIONS, this.uses, table, null);
      let written: ASTFragment;
      try {
        written = writer.fragment(writeKeptNode, { composer, node, compose });
      } catch (error) {
        if (UnkeptBodyError.is(error)) {
          node.dropAST();
          return 0;
        }
        throw error;
      }
      if (composer.parameters.length > 0 || (written.flags & AST_FLAG_POSITION_NAME) !== 0) {
        node.dropAST();
        return 0;
      }
      kept = table.astWriter.fragment(writeCopy, written);
      kept.readTables = composer.readTables;
      kept.placeholders = composer.placeholders;
      node.keepAST(DIALECT, kept);
      nodeAccounting?.engine?.recordKeptFragment(
        kept,
        kept.placeholders.length,
        kept.readTables.length,
      );
    }
    if (kept.region !== table.astRegion) {
      return 0;
    }
    if ((kept.flags & AST_FLAG_PARAMETER) !== 0 && renamingScope(context) !== undefined) {
      return 0;
    }
    this.uses.use(table, true);
    nodeAccounting?.engine?.recordKeptListRead(
      kept,
      kept.placeholders.length,
      kept.readTables.length,
      this.kept,
    );
    for (const name of kept.readTables) {
      this.readsTable(name);
    }
    this.#referencesFree(kept.placeholders, undefined);
    return this.writer.reference(kept);
  }

  /**
   * A composition record over the prepared body `body` of `template`, read
   * with the slot values `args` in `context`, or `0` when the body composes
   * into the fragment being written: the caller then composes the body in
   * the context that binds the slots. `compose` composes the body in its
   * position `position` ({@link HOLE}): an expression, a select item or a
   * statement. `composers` compose each argument in the position of its hole.
   * `module` says that the template is a constant of this dialect's modules.
   *
   * The body is written once as a fragment with a hole for each slot it
   * reads ({@link hole}), and each use writes one argument for each hole,
   * composed in `context` in slot order, so the values of a statement take
   * their positions in the order of the arguments. A hole stands for an
   * expression, one select item, the elements of a list of select items, a
   * relation, a statement, a name, the `rows` record of a `LIMIT` or the
   * `GROUP BY` of a clause. The argument of an optional slot that the use
   * binds no value to is absent, which a reader reads as the absent field
   * that holds the hole. A literal slot value is a literal
   * parameter record ({@link literalSlotArgument}), as it is when the
   * template composes inline. A level scope of `context` that
   * renames names binds them around the body, as {@link #bound} does around
   * a text leaf.
   *
   * A level context is no record: it marks a nested level for one statement
   * and can rename the placeholders below the level. A body is therefore
   * written outside every level scope that a context slot brings, and its
   * records hold no value of the slot, so a context slot has no hole. A use
   * composes inline when it needs what the body does not hold: when the
   * statement marks its levels and the body holds a level with a context or
   * stands in a position other than an expression, or when a context slot's
   * value renames names or is not known ({@link #composesUse}). A level of
   * the body whose context is in the body is written with that context.
   *
   * A template composes inline in every statement when its body has no
   * fragment with holes: a record of the body depends on the value of a
   * slot ({@link slotValueNeeded}), a slot is in a position that has no
   * hole, a read of the body throws, or the body holds a value that text
   * names beside the statement or a placeholder with the name of a
   * position. A value that the body fixes otherwise is a hole whose
   * argument is the value's position in the use ({@link #valueHole}). The composer
   * records that on the template (`QueryTemplate.composeInline`) and does
   * not write the body again. Whether a template composes inline therefore
   * follows from the template, and whether a use composes inline from the
   * use, so the text of a statement does not depend on which body fragments
   * are kept.
   *
   * The table of {@link #bodyTable} keeps the fragment of a body. A body
   * that no table keeps is written into the region of the statement for
   * each use. Both have one hash, and a composition has the hash of its
   * record over the hash of the body, so the structural hash of a statement
   * does not depend on which table keeps the body.
   *
   * A fragment that a table keeps references only fragments of its table's
   * chain. A statement writes into its own region a body that no table of
   * its chain keeps, and the fragment that gives a body the names of a
   * renaming scope. Neither can be referenced by a fragment that a table
   * keeps, so a composer that writes one throws `UnkeptBodyError` there:
   * its owner keeps no fragment and composes into each statement, where the
   * invocation is the same composition as for a node that no table stores.
   */
  composition(
    template: AnyTemplate,
    body: QueryNode,
    args: readonly SlotBinding[],
    context: NodeContext,
    compose: ElementComposer,
    position: number,
    composers: HoleComposers,
    module: boolean,
  ): number {
    if (
      template.composesInline(DIALECT) ||
      !this.#composesUse(template, body, args, context, position, composers)
    ) {
      return 0;
    }
    const written = this.#bodyFragment(template, body, compose, position, module);
    if (written === null) {
      return 0;
    }
    const { writer } = this;
    let { fragment } = written;
    if (fragment.region.kept) {
      nodeAccounting?.engine?.recordKeptListRead(
        fragment,
        fragment.placeholders.length,
        fragment.readTables.length,
        this.kept,
      );
    }
    for (const name of fragment.readTables) {
      this.readsTable(name);
    }
    if ((fragment.flags & AST_FLAG_PARAMETER) !== 0) {
      const scope = renamingScope(context);
      if (scope !== undefined) {
        if (this.table !== null) {
          throw new UnkeptBodyError();
        }
        fragment = writer.fragment(writeRenamedBody, { fragment, scope });
      }
      this.#referencesFree(written.fragment.placeholders, scope);
    }
    const slots = template.slotNodes;
    const { holes, kinds, values } = written;
    const words: number[] = [];
    for (let hole = 0; hole < holes.length; hole++) {
      const index = holes[hole]!;
      words.push(
        index < slots.length
          ? this.#argument(slots[index]!, args[index], kinds[hole]!, context, composers)
          : this.#valueArgument(values[index - slots.length]!, kinds[hole]!),
      );
    }
    const list = writer.list(holes.length === 0 ? 0 : holes.at(-1)! + 1);
    for (let hole = 0; hole < holes.length; hole++) {
      writer.element(list, holes[hole]!, words[hole]!);
    }
    return writer.composition(fragment, list);
  }

  /**
   * Whether this use of `template` can compose over the fragment of its
   * prepared body `body` in the position `position`, with the slot values
   * `args`. A statement that marks its levels gives each level a mark index
   * of its own, which a body does not hold, so it composes inline a body
   * that holds a level with a context and a body outside an expression
   * position, around which its levels are counted. A context slot whose
   * value renames names applies the names to the placeholders below its
   * level, which the body holds as written; one whose value the use does
   * not know, a slot of an invocation outside, may do so. A value that
   * composes into a record of the body other than its argument
   * (`HoleComposers.inline`) composes inline as well.
   */
  #composesUse(
    template: AnyTemplate,
    body: QueryNode,
    args: readonly SlotBinding[],
    context: NodeContext,
    position: number,
    composers: HoleComposers,
  ): boolean {
    if (
      this.options.levels &&
      (position !== HOLE.expression || (body.kinds & NodeKinds.levelContext) !== 0)
    ) {
      return false;
    }
    const slots = template.slotNodes;
    for (let index = 0; index < slots.length; index++) {
      const slot = slots[index]!;
      if (slot.body.types === 'context') {
        if (!this.#structuralContext(args[index])) {
          return false;
        }
      } else if (composers.inline(slot, args[index], this, context)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Whether `value`, the value of a context slot, renames no name: no
   * context, a context without a renaming parameter scope, or a slot that
   * this composer writes as a hole, whose value a use of the body decides.
   */
  #structuralContext(value: SlotBinding): boolean {
    if (value === undefined) {
      return true;
    }
    if (QuerySlotNode.is(value)) {
      return this.holds(value);
    }
    if (!isContextSlotValue(value) || value === undefined) {
      return false;
    }
    const { parameters } = value;
    return parameters === undefined || parameters.suffix === '' || parameters.names.length === 0;
  }

  /**
   * The argument word of the value `value` of `slot`, read in `context`, for
   * a hole in the position `kind` ({@link HOLE}): the parameter record of a
   * literal slot value in an expression position
   * ({@link literalSlotArgument}), the list of the items of a list of select
   * items, the string of a name, and otherwise the word that the composer of
   * `holes` for the position returns.
   */
  #argument(
    slot: QuerySlotNode,
    value: SlotBinding,
    kind: number,
    context: NodeContext,
    holes: HoleComposers,
  ): number {
    switch (kind) {
      case HOLE.select_items:
        return this.items(value, context, holes.select_item);
      case HOLE.expressions:
        return this.listWord(value, context, holes.expression, kind);
      case HOLE.sorts:
        return this.listWord(value, context, holes.sort, kind);
      case HOLE.group_items:
        return this.listWord(value, context, holes.group_item, kind);
    }
    if (isOptionalSlot(slot) && readsAbsent(value, context)) {
      return 0;
    }
    if (!isQueryNode(value) || QueryListNode.is(value)) {
      throw new QueryTemplateError('A slot in a node position is bound to a list or a context.');
    }
    switch (kind) {
      case HOLE.expression: {
        const word = this.literalSlotArgument(slot, value, context);
        return word !== 0 ? word : holes.expression(value, this, context);
      }
      case HOLE.rows:
        return this.record(
          AST_TAG.rows,
          ROWS.count,
          this.#argument(slot, value, HOLE.expression, context, holes),
        );
      case HOLE.select_item:
        return holes.select_item(value, this, context);
      case HOLE.relation:
        return holes.relation(value, this, context);
      case HOLE.statement:
        return holes.statement(value, this, context);
      case HOLE.group_by:
        return holes.group_by(value, this, context);
      default:
        return this.nameWord(value, context);
    }
  }

  /** The argument of a hole for `fixed`, a value of the body, in the position `kind` ({@link #valueHole}). */
  #valueArgument(fixed: KeptBodyValue, kind: number): number {
    const { type } = fixed;
    const position = this.position(fixed.value, type);
    return kind === HOLE.value_position || type === null
      ? this.writer.integer(position)
      : this.writer.parameter(position, type, false);
  }

  /**
   * The parameter record of the literal slot value of `slot`, a slot in an
   * expression position, or `0` when the value composes as an expression.
   * `value` is the slot's value, or the slot itself, read in `context`.
   *
   * A slot of a literal kind (`literalSlotType`) whose value reads as a
   * literal of that kind that binds (`literalSlotValue`) takes the next
   * position of the statement's parameter list, with the type of the slot's
   * kind, as a literal parameter record (`ASTWriter.literalParameter`): the
   * text of a plan prints its placeholder, and a rendering prints the value
   * as a literal. A number is flagged when its text has a
   * fraction or an exponent. The record holds no value, so statements that
   * differ only in such values have one structure and one hash. The kind of
   * the slot in the expression position decides, also when its value reads
   * through slots of other kinds. A composition argument, a slot that an
   * inline composition reads and a slot of a root invocation follow this
   * rule. A composer of a prepared body writes such a value as its literal:
   * the value is fixed in the body, so every use of the body has it, and a
   * position would keep the body from having a fragment with holes.
   */
  literalSlotArgument(slot: QuerySlotNode, value: QueryNode, context: NodeContext): number {
    const type = literalSlotType(slot);
    if (type === undefined || this.body !== null) {
      return 0;
    }
    const read = this.slotValue(value, context);
    if (!isLiteralNode(read) || !((slot.body.types as string) in read.body)) {
      return 0;
    }
    const bound = literalSlotValue(read.body);
    if (bound === undefined) {
      return 0;
    }
    const name = CLICKHOUSE_TYPE_NAMES[type];
    return this.writer.literalParameter(this.position(bound, name), name);
  }

  /**
   * The fragment of the prepared body `body` of `template` with its holes:
   * the one the template keeps when this composer can reference it, and
   * otherwise a fragment written now, into the kept region of the table
   * that keeps it or into the region of the statement
   * ({@link composition}). Returns `null` when the body composes into the
   * fragment being written. Throws `UnkeptBodyError` when this composer
   * writes a fragment that a table keeps and no table of the chain keeps
   * the body.
   */
  #bodyFragment(
    template: AnyTemplate,
    body: QueryNode,
    compose: ElementComposer,
    position: number,
    module: boolean,
  ): BodyFragment | null {
    const chain = this.table ?? this.options.interning;
    const kept = template.keptBody(DIALECT);
    if (kept !== undefined) {
      const keeper = keeperOf(chain, kept.fragment.region);
      if (keeper !== null) {
        this.uses.use(keeper, true);
        return kept;
      }
      if (this.table !== null) {
        throw new UnkeptBodyError();
      }
      return this.#writeBody(template, body, compose, null, chain);
    }
    const table = this.#bodyTable(template, body, chain, position, module);
    if (table === null) {
      return this.#writeBody(template, body, compose, null, chain);
    }
    try {
      return this.#writeBody(template, body, compose, table, chain);
    } catch (error) {
      if (!UnkeptBodyError.is(error) || this.table !== null) {
        throw error;
      }
      return this.#writeBody(template, body, compose, null, chain);
    }
  }

  /**
   * The table that keeps the fragment of the prepared body `body` of
   * `template` in the position `position` ({@link HOLE}), or `null` when no
   * table keeps it:
   * - the process table, for a module template of the dialect and, in an
   *   expression position, for a template whose body holds no node or
   *   syntax of a store (`heldLevel`): such a template is a constant
   *   of a module unless its body holds what a store built. The process
   *   table never releases, so a template that is built for one query in an
   *   expression position must hold a node of a store or be derived;
   * - in any other position, `chain` itself for such a body. A statement
   *   template can be built for one query, such as the lowering of an
   *   authored query that a run owns, so the table of the statements that
   *   read the body keeps it and drops it when a release's mark does not
   *   visit the template. A body that the process table keeps serves the
   *   statements of every chain;
   * - the table of `chain` that stores the nodes of the body, for a body
   *   that holds nodes of a store. A release of that table drops the
   *   fragment when its mark does not visit the template;
   * - the table of the kept fragment that this composer writes
   *   ({@link table}), for a derived template, which a compile builds, and
   *   for a body whose table `chain` does not reach or its owner disposed.
   *   The owner of the kept fragment holds the template, so a mark that
   *   keeps the owner visits the template (`QueryInvocationNode.markInterned`).
   *   A statement composer has no such table.
   */
  #bodyTable(
    template: AnyTemplate,
    body: QueryNode,
    chain: QueryInterningTable,
    position: number,
    module: boolean,
  ): QueryInterningTable | null {
    if (module) {
      return q.process;
    }
    if (!template.derived) {
      const level = body === template.prepared ? template.heldLevel : heldLevel(body);
      if (level <= q.process.level) {
        if (position === HOLE.expression) {
          return q.process;
        }
        return chain.disposed ? this.table : chain;
      }
      if (level <= chain.level) {
        const table = chain.atLevel(level);
        if (!table.disposed) {
          return table;
        }
      }
    }
    return this.table;
  }

  /**
   * Writes the prepared body `body` of `template` with holes into the region
   * of the statement. With a `table`, the kept region of that table takes a
   * copy (`ASTWriter.copy`), which the table then keeps on the template.
   * Returns `null`, and records the inline state on the template, when the
   * body has no fragment with holes.
   */
  #writeBody(
    template: AnyTemplate,
    body: QueryNode,
    compose: ElementComposer,
    table: QueryInterningTable | null,
    chain: QueryInterningTable,
  ): BodyFragment | null {
    const { writer } = this;
    const composer = new ASTComposer(
      writer,
      table === null ? { levels: false, parameters: undefined, interning: chain } : KEPT_OPTIONS,
      this.uses,
      table,
      template,
    );
    let fragment: ASTFragment;
    try {
      fragment = writer.fragment(writeBody, { composer, body, compose });
    } catch (error) {
      // A table that keeps the body of the template wrote it, so the read that threw is not one of the body.
      if (UnkeptBodyError.is(error) || template.keptBody(DIALECT) !== undefined) {
        throw error;
      }
      // The invocations compose inline, where the same read throws when it applies to them.
      template.composeInline(DIALECT);
      return null;
    }
    const written = composer.#eligibleHoles(fragment);
    fragment.readTables = composer.readTables;
    fragment.placeholders = composer.placeholders;
    if (written === null) {
      // A template whose body another table keeps stays listed there with its fragment.
      if (template.keptBody(DIALECT) === undefined) {
        template.composeInline(DIALECT);
      }
      return null;
    }
    const { holes, kinds, values } = written;
    if (table !== null) {
      const { readTables, placeholders } = fragment;
      fragment = table.astWriter.fragment(writeCopy, fragment);
      fragment.readTables = readTables;
      fragment.placeholders = placeholders;
      table.keepTemplateAST(template, DIALECT, fragment, holes, kinds, values);
      nodeAccounting?.engine?.recordKeptFragment(fragment, placeholders.length, readTables.length);
      this.uses.use(table, true);
    }
    return { fragment, holes, kinds, values };
  }

  /**
   * The slot indexes that this composer wrote a hole for into `fragment`,
   * the fragment of its prepared body, in ascending order, with the
   * position of each hole and the values of the holes after the slots;
   * `null` when the fragment holds a value of one statement: a value under
   * its name beside the statement, or a placeholder with the name of a
   * position ({@link #reserved}).
   */
  #eligibleHoles(
    fragment: ASTFragment,
  ): { holes: number[]; kinds: number[]; values: readonly KeptBodyValue[] } | null {
    if (this.parameters.length > 0 || (fragment.flags & AST_FLAG_POSITION_NAME) !== 0) {
      return null;
    }
    const holes: number[] = [];
    const kinds: number[] = [];
    const written = this.#holes;
    if (written !== undefined) {
      for (let index = 0; index < written.length; index++) {
        const kind = written[index];
        if (kind !== undefined) {
          holes.push(index);
          kinds.push(kind);
        }
      }
    }
    return { holes, kinds, values: this.#values ?? NO_VALUES };
  }
}

/** What a kept fragment is composed with: no level marks and no values beside the tree. */
const KEPT_OPTIONS: ComposeOptions = {
  levels: false,
  parameters: undefined,
  // A composer of a kept fragment writes the closed nodes below into the fragment, so it reads no table.
  interning: q.process,
};

/** The name of a position of a statement's parameter list; see `parameterName`. */
const POSITION_NAME = /^qp(\d+)$/;

/** Whether `slot` is an optional slot, which a use can bind to no value. */
function isOptionalSlot(slot: QuerySlotNode): boolean {
  const { types } = slot.body;
  return typeof types === 'object' && 'optional' in types;
}

/** Whether `value`, read in `context` through the slots of the entered invocations, is no value. */
function readsAbsent(value: SlotBinding, context: NodeContext): boolean {
  while (QuerySlotNode.is(value)) {
    const declaring = context.declaring(value);
    if (declaring === undefined) {
      return false;
    }
    value = declaring.arguments[value.body.index];
    context = context.valueContext(declaring);
  }
  return value === undefined;
}

/** Whether `node` is a list slot, which contributes the elements of its value to a list. */
function isListSlot(node: unknown): boolean {
  if (!QuerySlotNode.is(node)) {
    return false;
  }
  const { types } = node.body;
  return typeof types === 'object' && 'list' in types;
}

/** The error for a slot that no entered invocation declares, where it cannot be a placeholder. */
export function unbound(): Error {
  return new QueryTemplateError('a slot node is read outside an invocation of its template');
}

export function kindLabel(node: QueryNode): string {
  return node.kind ?? 'node';
}
