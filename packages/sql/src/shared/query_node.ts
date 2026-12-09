import type { Resolution } from '@noemata/std/resolution.ts';
import type {
  AbsoluteTimerange,
  TimeInterval,
  Timezone,
  TimerangeTransform,
} from '@noemata/std/timerange/timerange_types.ts';
import type { QueryMeasure } from './query_measure.ts';
import type { SQLPlaceholder } from './placeholders.ts';
import { invocationRootShape, QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode, QueryNodeListBase } from './query_list_node.ts';
import { NodeRead } from './node_read.ts';
import type { InternedMark } from './interned_mark.ts';
import { NodeKinds } from './node_kinds.ts';
import { QueryObjectNode } from './query_object_node.ts';
import { InternedObjectNode, type InternedObjectClass } from './interned_object_node.ts';
import {
  mapNodes,
  QueryLeafNode,
  QueryNodeBase,
  setNodeProbe,
  type QueryChildMap,
  type QueryChildTest,
  type QueryNodeClass,
} from './query_node_base.ts';
import type { ParseContext } from './parse_context.ts';
import { ParsedByOtherDialectError } from './parsed_by_other_dialect_error.ts';
import type { LoweringContext } from './lowering_context.ts';
import { isOrderByAllSort } from './order_by_all.ts';
import type { QueryNodeText } from './query_node_text.ts';
import type { QueryNodeVisitor } from './query_node_visitor.ts';
import {
  boundOffset,
  childList,
  rowCountNode,
  someIn,
  someOf,
  someSelectChild,
} from './query_node_children.ts';
import { QueryInterningTable } from './query_interning_table.ts';
import { QuerySyntax, type QuerySyntaxPosition } from './query_syntax.ts';
import { queryTemplate, type QueryTemplate, type TemplateResult } from './query_template.ts';
import type { SlotTypes, TemplateValue, TemplateValues } from './query_template_slot.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { NodeContext } from './node_context.ts';
import type { SQLDialect } from './sql_dialect.ts';
import type {
  QueryFragment,
  QueryFragmentParameterValue,
  QueryValueExpression,
} from './query_fragment.ts';
import { isQueryFragment, isQueryIdentifierObject } from './query_fragment.ts';

/** Time range, resolution, and filters used to compile and render a query level. */
export interface QueryRenderContext {
  /** Time range used by the query and its time macros. */
  timerange?: AbsoluteTimerange;
  /**
   * The end the window scalars (`_time_end`, `_time_range`, `_time_grain`) read,
   * before `transform`, when it is earlier than `timerange.end`: the selected end
   * of a window expanded to the bucket grid.
   */
  selectedEnd?: number;
  /**
   * Resolution used to determine time bucket width and inject `_time_bucket`
   * and `_time_interval` values.
   */
  resolution?: Resolution;
  /** Timezone used to align time buckets. */
  timezone?: Timezone;
  /** Transformation applied to `timerange` before compilation. */
  transform?: TimerangeTransform;
  /** Optional bucket width. Macros derive it from `timerange` and `resolution` when absent. */
  interval?: TimeInterval;
  /**
   * Whether the level applies the filters of the view it compiles against to
   * the scans of the view tables they list.
   */
  filtered?: boolean;
  /**
   * The parameters a compiled level binds under names of its own; see
   * {@link LevelParameters}. Only a compiled nested level carries them.
   */
  parameters?: LevelParameters;
  /**
   * The statement level whose context values this level reads, by its index
   * in the level contexts the execution that compiles the statement carries.
   * The context holds no value, so one statement node serves every execution.
   */
  level?: number;
}

/**
 * The parameters a compiled level binds under names of its own: a
 * placeholder read in the level whose name is in `names` reads as that name
 * followed by `suffix` (`NodeContext.lookupParameter`). The scope holds
 * structure, no value, so a level that carries only a scope stays closed.
 */
export interface LevelParameters {
  readonly suffix: string;
  readonly names: readonly string[];
}

/**
 * Whether the level context `context` holds no compile input: it holds no
 * field apart from {@link QueryRenderContext.parameters} and
 * {@link QueryRenderContext.level}.
 */
export function isStructuralLevelContext(context: object): boolean {
  for (const key in context) {
    if (Object.hasOwn(context, key) && key !== 'parameters' && key !== 'level') {
      return false;
    }
  }
  return true;
}

/** A predicate applied to one or more view table scans during compilation. */
export interface QueryContextFilter {
  expression: QueryFragment | QueryExpressionNode;
  /** The view tables the predicate applies to; every table when omitted. */
  tables?: string[];
}

/** Options for rendering a query node. */
export interface QueryRenderOptions {
  /**
   * Also return {@link RenderedLevel} for each nested level that carries its
   * own context. The root level's context is not included.
   */
  levels?: boolean;
  /**
   * Values for placeholders that have no value in the tree, keyed by
   * placeholder name. A tree parameter is named after its position in the
   * statement's parameter list and never takes one of these names, whatever
   * its value. Bound values are omitted from the rendered parameters.
   */
  parameters?: Readonly<Record<string, unknown>>;
  /**
   * The interning table whose chain stores the interned nodes of the tree. A
   * dialect keeps the AST fragment of a closed interned node in the region
   * of the node's table, which it finds through this table. Without it, the
   * dialect finds only the process table, and composes a node of another
   * table again on each render. Optional because a render of module
   * constants or of uncached nodes has no other table. A render of a
   * compiled query passes the table of its compile
   * (`CompiledQuery.interning`).
   */
  interning?: QueryInterningTable;
}

/** Rendered SQL and, when requested, its nested levels with their own context. */
export interface RenderedQuery {
  sql: string;
  parameters?: Record<string, unknown>;
  /**
   * Each placeholder of `sql` in source order, with its offsets, as the
   * renderer wrote it. Absent when the renderer did not record them: the
   * root is not a statement, or text printed as written holds a brace the
   * lexer finds no placeholder in. A reader then scans `sql`.
   */
  placeholders?: readonly SQLPlaceholder[];
  /** Present with `QueryRenderOptions.levels`; sorted by offset. */
  levels?: RenderedLevel[];
}

/** A nested query level of rendered SQL that carries its own context. */
export interface RenderedLevel {
  /** Offset in the rendered SQL, in UTF-16 code units, where the level's query starts. */
  offset: number;
  /**
   * The level's query: a select, or a set operation, which starts at the same
   * offset as its first select.
   */
  kind: 'select' | 'set_operation';
  context: QueryRenderContext;
}

export type QueryLogicalType =
  | 'string'
  | 'bool'
  | 'int32'
  | 'int64'
  | 'uint32'
  | 'uint64'
  | 'float64'
  | 'date'
  | 'datetime'
  | 'datetime64'
  | 'json';

export type QueryParamType = QueryLogicalType;

/** (1) A bound parameter. The engine assigns the placeholder name and maps the type to the dialect. */
export class QueryParamNode extends QueryLeafNode<
  'param',
  { name?: string; value: QueryFragmentParameterValue; type: QueryParamType }
> {
  constructor(body: QueryParamNode['body']) {
    super('param', body);
  }

  /** Passes the bound value to `mark`: the value of a run can hold nodes. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body.value);
  }

  /** A parameter. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.param;
  }

  /** The value is data. */
  static override bodyKinds(_body: unknown): number {
    return 0;
  }

  /** A parameter holds a bound value. */
  static override closedBody(_body: unknown): boolean {
    return false;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.param(this, arg, context);
  }

  /** The payload is data, even when it holds expression-shaped values or nodes. */
  static override writePayload(text: QueryNodeText, body: QueryParamNode['body']): void {
    text.payload(body, false);
  }
}

/**
 * An expression that `dialect` wrote in another spelling than the standard
 * one of its structure, such as `equals(a, b)` for `a = b`. The node holds
 * the structure and the dialect, and not the spelling: a render prints the
 * structure. `q.cached.native` returns one node for each expression and
 * dialect.
 */
export class QueryNativeNode extends QueryNodeBase<
  'native',
  { node: QueryExpressionNode; dialect: SQLDialect }
> {
  constructor(body: QueryNativeNode['body']) {
    super('native', body);
  }

  /** A native node. */
  static override ownKinds(_body: QueryNativeNode['body']): number {
    return NodeKinds.native;
  }

  /** The inner node. */
  static override bodyKinds(body: QueryNativeNode['body']): number {
    return QueryNodeBase.kindsIn(body.node);
  }

  /** The payload holds the dialect and the inner node. */
  static override writePayload(text: QueryNodeText, body: QueryNativeNode['body']): void {
    text.ascii('{"dialect":');
    text.string(body.dialect);
    text.ascii(',"node":');
    text.child(body.node);
    text.ascii('}');
  }

  static override holdsUncachedNode(body: QueryNativeNode['body'], level: number): boolean {
    return super.holdsUncachedNode(body.node, level);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.native(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.node];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.node, arg);
  }

  /** The inner node was read from the spelling, so it holds no text to parse. */
  protected override parseIn(): void {}

  /** The expression without its spelling. */
  override get structuralNode(): QueryExpressionNode {
    return this.body.node;
  }
}

/**
 * (2) A SQL identifier: a {@link QueryUnqualifiedIdentifierNode} name or a
 * {@link QueryQualifiedIdentifierNode} path. Both subclasses have the kind
 * `identifier`.
 */
export abstract class QueryIdentifierNode<
  U extends string | string[] = string | string[],
> extends QueryLeafNode<'identifier', U> {
  constructor(body: U) {
    super('identifier', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.identifier(this, arg, context);
  }

  static is(value: unknown): value is QueryIdentifierNode {
    return value instanceof QueryIdentifierNode;
  }
}

/** One SQL name, such as a column, an alias, a CTE name, or a window name. */
export class QueryUnqualifiedIdentifierNode extends QueryIdentifierNode<string> {
  /** An identifier. */
  static override ownKinds(_body: string): number {
    return NodeKinds.identifier;
  }

  /** The body is a name. */
  static override bodyKinds(_body: string): number {
    return 0;
  }

  static override writePayload(text: QueryNodeText, body: string): void {
    text.string(body);
  }

  static override is(value: unknown): value is QueryUnqualifiedIdentifierNode {
    return value instanceof QueryUnqualifiedIdentifierNode;
  }

  /** The name itself. A name that starts with `\u0000` has no text key, so no name has the key of a path. */
  static override textKey(body: string): string | undefined {
    return body.charCodeAt(0) === 0 ? undefined : body;
  }
}

/** A qualified path of two or more names: `['db', 'tbl']` → `"db"."tbl"`. */
export class QueryQualifiedIdentifierNode extends QueryIdentifierNode<string[]> {
  /** Throws a `TypeError` for a path of fewer than two names. */
  constructor(body: string[]) {
    if (body.length < 2) {
      throw new TypeError(
        `A qualified identifier needs two or more names, got ${JSON.stringify(body)}.`,
      );
    }
    super(body);
  }

  static override writePayload(text: QueryNodeText, body: string[]): void {
    text.payload(body, true);
  }

  /** A qualified identifier. */
  static override ownKinds(_body: string[]): number {
    return NodeKinds.qualifiedIdentifier;
  }

  /** The body is a path of names. */
  static override bodyKinds(_body: string[]): number {
    return 0;
  }

  static override is(value: unknown): value is QueryQualifiedIdentifierNode {
    return value instanceof QueryQualifiedIdentifierNode;
  }

  /** `\u0000` and the JSON text of the path. */
  static override textKey(body: string[]): string {
    return `\u0000${JSON.stringify(body)}`;
  }
}

/**
 * The text key of an identifier node, or `undefined` for a node of another
 * class in an identifier position, such as a slot in a prepared template body.
 */
function identifierTextKey(node: QueryNodeBase<string, unknown>): string | undefined {
  if (QueryUnqualifiedIdentifierNode.is(node)) {
    return QueryUnqualifiedIdentifierNode.textKey(node.body);
  }
  if (QueryQualifiedIdentifierNode.is(node)) {
    return QueryQualifiedIdentifierNode.textKey(node.body);
  }
  return undefined;
}

/**
 * Writes `body` as its payload, with the identifier node in each of `keys`
 * written as its name or path, so that a payload writes a binding name
 * inline, as the string it was before names became nodes. Keys then do not
 * depend on the name node's identity or cache state. A node of another class
 * in that position, such as a slot in a prepared template body, stays a child
 * reference.
 */
function writeNamesInline<B extends object>(
  text: QueryNodeText,
  body: B,
  keys: readonly (keyof B & string)[],
): void {
  text.fieldsWith(body, keys, inlineName);
}

/** The fields {@link writeNamesInline} writes inline for a binding name, an alias, and a qualifier. */
const NAME_FIELD: readonly ['name'] = ['name'];
const ALIAS_FIELD: readonly ['alias'] = ['alias'];
const QUALIFIER_FIELD: readonly ['qualifier'] = ['qualifier'];

/** The name or path of an identifier node, and any other value unchanged. */
function inlineName(value: unknown): unknown {
  return QueryIdentifierNode.is(value) ? value.body : value;
}

/**
 * A SQL literal. A number keeps its source text, so `1.10` and `1e9` render as
 * written and a 64-bit integer survives the trip; a string holds the decoded
 * value, and the dialect quotes and escapes it when it renders.
 */
export type QueryLiteral =
  | { number: { text: string } }
  | { string: { value: string } }
  | { bool: { value: boolean } }
  | { null: Record<string, never> };

/** A literal node; `L` narrows the literal variant. */
export class QueryLiteralNode<L extends QueryLiteral = QueryLiteral> extends QueryLeafNode<
  'literal',
  L
> {
  constructor(body: L) {
    super('literal', body);
  }

  /** The body is data. */
  static override bodyKinds(_body: unknown): number {
    return 0;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.literal(this, arg, context);
  }

  /** The body holds no nodes. */
  override mapChildren<A>(_map: QueryChildMap<A>, _arg: A): this {
    return this;
  }

  static override writePayload(text: QueryNodeText, body: QueryLiteralNode['body']): void {
    const literal: QueryLiteral = body;
    if ('number' in literal) {
      text.ascii('{"number":{"text":');
      text.string(literal.number.text);
      text.ascii('}}');
    } else if ('string' in literal) {
      text.ascii('{"string":{"value":');
      text.string(literal.string.value);
      text.ascii('}}');
    } else {
      text.payload(literal, true);
    }
  }

  /** Returns a key with a variant prefix, such as `n1.5`, `sabc`, `b1`, or `z` for `NULL`. */
  static override textKey(body: QueryLiteralNode['body']): string {
    const literal: QueryLiteral = body;
    if ('number' in literal) {
      return `n${literal.number.text}`;
    }
    if ('string' in literal) {
      return `s${literal.string.value}`;
    }
    if ('bool' in literal) {
      return literal.bool.value ? 'b1' : 'b0';
    }
    return 'z';
  }
}

/**
 * (3) SQL text for one grammar position, with values for its `{name:Type}`
 * placeholders. The dialect reads the text with the grammar of its position
 * when the node parses, and the leaf keeps that node as its `node`: walks,
 * visitors, and reads see the leaf as the node it reads as, and the leaf
 * stays in its parent. Text the dialect cannot read has no `node` and renders
 * as written. Prefer structured nodes in new code for portability.
 */
export class QuerySyntaxNode<
  out P extends QuerySyntaxPosition = QuerySyntaxPosition,
> extends QueryNodeBase<
  'syntax',
  {
    syntax: QuerySyntax<P>;
    /** Values for the text's placeholders. */
    parameters?: Record<string, QueryFragmentParameterValue>;
    /**
     * Statement position only: the render context of the level the text is,
     * carried onto the select the text parses to ({@link QuerySelectNode}'s
     * `context`).
     */
    context?: QueryRenderContext;
    /**
     * The node the dialect read the text to, which the leaf's first parse
     * sets; absent before the leaf parses and for text the dialect cannot
     * read. The key leaves it out, since the text determines it.
     */
    node?: QueryNode;
  }
> {
  /** The dialect whose parse set {@link node}, or `undefined` before the leaf parses. */
  #reader: SQLDialect | undefined;

  constructor(body: QuerySyntaxNode<P>['body']) {
    super('syntax', body);
  }

  /** A text leaf. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.text;
  }

  /** The values and the context are data, and the parse is read from the leaf; see `node_kinds.ts`. */
  static override bodyKinds(_body: unknown): number {
    return 0;
  }

  /** The SQL text. */
  get text(): string {
    return this.body.syntax.text;
  }

  /** A text with bound parameters or a level context is open; other text is closed. */
  static override closedBody(body: QuerySyntaxNode['body'], _below: number): boolean {
    return body.parameters === undefined && body.context === undefined;
  }

  /** The parse is built from the text; a leaf is interned when a cached syntax builder built it. */
  static override holdsUncachedNode(_body: unknown, _level: number): boolean {
    return false;
  }

  /**
   * `NodeContext.visit` reads a parsed leaf as its parse, so a visitor's
   * `syntax` handler sees only text the dialect cannot read.
   */
  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.syntax(this, arg, context);
  }

  /** The parse is the leaf's one child. */
  override someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const node = this.body.node;
    return node !== undefined && test(node, arg);
  }

  /**
   * The leaf when `map` returns its parse, and otherwise the node `map`
   * returns, which stands in place of the leaf: its text does not read as
   * the mapped node, so no leaf keeps it.
   */
  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    const node = this.body.node;
    if (node === undefined) {
      return this;
    }
    const mapped = map(node, arg);
    // A text leaf in a position reads as a node of that position, as its mapped parse does.
    return mapped === node ? this : (mapped as this);
  }

  /** The structural key of a parsed leaf is its parse's, so text and the structure it reads as share a key. */
  override get structuralNode(): QueryNodeBase<string, unknown> {
    return this.body.node ?? this;
  }

  /** Whether the leaf is its structural node changes when it parses, so a parent never keeps the leaf's key as its own. */
  protected override isOwnStructure(): boolean {
    return false;
  }

  /** A leaf that no dialect has read gets its parse's structural key once one does. */
  protected override get structureFinal(): boolean {
    return this.#reader !== undefined;
  }

  /** The leaf parses itself; its parse holds no text to parse again. */
  protected override parseTree(context: ParseContext): void {
    this.parseIn(context);
  }

  /** A bare leaf's parse returns the node it reads as. */
  protected override get parseRoot(): QueryNodeBase<string, unknown> {
    return this.structuralNode;
  }

  /** A parsed leaf reads as its parse. */
  protected static override readonly transparent = true;

  /** The parse, or the leaf itself before it parses and for text the dialect cannot read: its structural node. */
  protected override get readsAs(): QueryNodeBase<string, unknown> {
    return this.structuralNode;
  }

  /**
   * Sets the node the dialect reads the text to as the leaf's `node`. Text
   * without values or a level context reads as the reading its syntax keeps,
   * which every leaf of the syntax shares. A leaf keeps the parse of the
   * first dialect that reads it, and another dialect's parse of it throws
   * {@link ParsedByOtherDialectError}.
   */
  protected override parseIn(context: ParseContext): void {
    const dialect = context.parser.name;
    const reader = this.#reader;
    if (reader === dialect) {
      return;
    }
    if (reader !== undefined) {
      throw new ParsedByOtherDialectError(this.text, reader, dialect);
    }
    const node = QuerySyntaxNode.#readIn(this, context);
    this.#reader = dialect;
    if (node !== undefined) {
      this.body.node = node;
    }
  }

  /**
   * The node the dialect reads the text of `leaf` to, or `undefined` when it
   * cannot read the text or reads it as the leaf, as a reduction keeps text it has
   * no node form for. Throws when the dialect's parse of text with values
   * returns a new leaf of the same text, which `QueryParser.parseSyntax`
   * rules out: a visit that parses the leaf a parse returned would build
   * such leaves without end.
   */
  static #readIn(leaf: QuerySyntaxNode, context: ParseContext): QueryNode | undefined {
    const { syntax, parameters, context: level } = leaf.body;
    let parsed: QueryNode | undefined;
    if (parameters === undefined && level === undefined) {
      const reading = context.parser.readSyntax(syntax);
      // A reading that keeps the whole text as text is the text itself; the
      // reading belongs to the syntax, so it cannot return the leaf.
      parsed = 'node' in reading && !keepsText(reading.node, leaf) ? reading.node : undefined;
    } else {
      parsed = parseLeaf(leaf, context);
      if (parsed !== leaf && keepsText(parsed, leaf)) {
        throw new Error(`The dialect reduced text to a new leaf of the same text: ${leaf.text}`);
      }
    }
    return parsed === leaf ? undefined : parsed;
  }

  /**
   * The key of the `raw` text node this leaf replaced, `{"raw":{"sql":…}}`
   * with its values and level context, because installed resource names hash
   * structural keys. The key leaves the position out, as the `raw` key did.
   */
  override get keyKind(): string {
    return 'raw';
  }

  /** The text, values, and level context are data; see {@link keyKind}. */
  static override writePayload(text: QueryNodeText, body: QuerySyntaxNode['body']): void {
    const { syntax, parameters, context } = body;
    text.payload({ sql: syntax.text, parameters, context }, false);
  }
}

/**
 * Whether `node` is text without a parse: a syntax leaf before it parses, or
 * one whose text the dialect cannot read, which renders as written. A parsed
 * leaf reads as its parse.
 */
export function isRawText(node: QueryNode): node is QuerySyntaxNode {
  return node.kind === 'syntax' && node.body.node === undefined;
}

/**
 * Whether `read`, a reading or a parse of `leaf`'s text, keeps the whole text
 * as text: the text reduces no further (see `QueryParser.parseSyntax`).
 */
export function keepsText(read: QueryNode, leaf: QuerySyntaxNode): boolean {
  return isRawText(read) && read.text === leaf.text;
}

/** Whether `node` is a text leaf with a parse, which reads as its parse. */
export function isParsedText(node: QueryNode): node is QuerySyntaxNode {
  return node.kind === 'syntax' && node.body.node !== undefined;
}

/** The parse of a leaf with values or a level context; see {@link QuerySyntaxNode.parseIn}. */
function parseLeaf(node: QuerySyntaxNode, context: ParseContext): QueryNode {
  const parsed = context.parser.parseSyntax(node);
  const level = node.body.context;
  return level === undefined || parsed === node ? parsed : withLevelContext(parsed, level);
}

/**
 * (3b) A `{name:Type}` placeholder whose value the plan binds by `name`. The
 * dialect spells the placeholder and its type.
 */
export class QueryPlaceholderNode extends QueryLeafNode<
  'placeholder',
  { name: string; type: QueryParamType }
> {
  constructor(body: QueryPlaceholderNode['body']) {
    super('placeholder', body);
  }

  /** A placeholder. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.placeholder;
  }

  /** The body is data. */
  static override bodyKinds(_body: unknown): number {
    return 0;
  }

  /** A placeholder names a value the plan binds. */
  static override closedBody(_body: unknown): boolean {
    return false;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.placeholder(this, arg, context);
  }
}

/** The name of `macro`: the key of its one field. */
export function macroName(macro: QueryMacro): MacroName {
  for (const name in macro) {
    // A macro body has exactly one field, whose key is the macro's name.
    return name as MacroName;
  }
  throw new Error('A macro body has no field.');
}

/** The names of the macros. */
export type MacroName = QueryMacro extends infer M ? (M extends M ? keyof M : never) : never;

/** (6) A dialect-agnostic instruction the engine lowers to efficient dialect SQL. */
export class QueryMacroNode<M extends QueryMacro = QueryMacro> extends QueryNodeBase<'macro', M> {
  constructor(body: M) {
    super('macro', body);
  }

  /** A macro, and a measure. */
  static override ownKinds(body: QueryMacro): number {
    return 'measure' in body ? NodeKinds.macro | NodeKinds.measure : NodeKinds.macro;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.macro(this, arg, context);
  }

  /**
   * The node the macro stands for, built from its operands with `build` by
   * the lowering of its name in `context.catalogs.macros`, on each call. A
   * printer reads the expansion through its dialect's macro templates
   * instead. Throws for a `measure`, which the view table that declares it
   * lowers before it renders.
   */
  lower(context: LoweringContext, build: QueryBuilder): QueryExpressionNode {
    this.recordCall('lower');
    const macro: QueryMacro = this.body;
    const type = macroName(macro);
    if (type === 'measure') {
      throw new Error('A measure must be lowered before it renders.');
    }
    // Each lowering takes the operands of the macro of its name, a pairing the
    // union of lowerings cannot express.
    const lower = context.catalogs.macros[type] as (
      operands: unknown,
      build: QueryBuilder,
    ) => QueryExpressionNode;
    return lower((macro as Partial<Record<MacroName, unknown>>)[type], build);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { body: macro } = this;
    if ('time_bucket' in macro) {
      const { source, interval, timezone } = macro.time_bucket;
      return test(source, arg) || test(interval, arg) || test(timezone, arg);
    }
    if ('timerange' in macro) {
      const { source, start, end } = macro.timerange;
      return test(source, arg) || test(start, arg) || test(end, arg);
    }
    if ('timestamp' in macro) {
      return test(macro.timestamp.source, arg) || test(macro.timestamp.timezone, arg);
    }
    if ('time_interval' in macro) {
      return test(macro.time_interval.interval, arg);
    }
    if ('epoch_millis' in macro) {
      return test(macro.epoch_millis.source, arg);
    }
    if ('from_epoch_millis' in macro) {
      return test(macro.from_epoch_millis.source, arg);
    }
    if ('iso_timestamp' in macro) {
      return test(macro.iso_timestamp.source, arg);
    }
    if ('sha256_hex' in macro) {
      return test(macro.sha256_hex.source, arg);
    }
    if ('encode_route_segment' in macro) {
      return test(macro.encode_route_segment.source, arg);
    }
    if ('list' in macro) {
      return someOf(macro.list.elements, test, arg);
    }
    if ('list_concat' in macro) {
      return someOf(macro.list_concat.lists, test, arg);
    }
    if ('list_slice' in macro) {
      return test(macro.list_slice.source, arg) || test(macro.list_slice.offset, arg);
    }
    return false;
  }
}

/**
 * (8) A `WITH`-clause item: `<name> AS (<body>)`, naming a derived table.
 * Valid only as a member of a `WITH` list — it renders the CTE binding form, not
 * a standalone expression — so it is excluded from the scalar / table subsets.
 * `materialized` renders `<name> AS MATERIALIZED (<body>)`, requesting
 * once-per-statement evaluation from databases that support it.
 */
export class QueryCTENode extends QueryNodeBase<
  'cte',
  {
    name: QueryUnqualifiedIdentifierNode;
    columns?: string[];
    materialized?: true;
    body: QueryNode;
  }
> {
  constructor(body: QueryCTENode['body']) {
    super('cte', body);
  }

  /** A `WITH` entry. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.withEntry;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.cte(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.body];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.body, arg);
  }

  /** The payload writes the name inline; see {@link writeNamesInline}. */
  static override writePayload(text: QueryNodeText, body: QueryCTENode['body']): void {
    writeNamesInline(text, body, NAME_FIELD);
  }

  /** The name is a binding, not an operand. */
  static override holdsUncachedNode(body: QueryCTENode['body'], level: number): boolean {
    return super.holdsUncachedNode(body.body, level);
  }

  /** Maps the body; the name is a binding. */
  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    return this.mapField('body', map, arg);
  }
}

/**
 * (8b) A `WITH`-clause item binding a scalar expression to a name:
 * `<body> AS <name>` — a common scalar expression (CSE). Valid only as a
 * member of a `WITH` list, like {@link QueryCTENode}; the name is a binding,
 * never a reference.
 */
export class QueryCSENode extends QueryNodeBase<
  'cse',
  { name: QueryUnqualifiedIdentifierNode; body: QueryExpressionNode }
> {
  constructor(body: QueryCSENode['body']) {
    super('cse', body);
  }

  /** A `WITH` entry. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.withEntry;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.cse(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.body];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.body, arg);
  }

  /** The payload writes the name inline; see {@link writeNamesInline}. */
  static override writePayload(text: QueryNodeText, body: QueryCSENode['body']): void {
    writeNamesInline(text, body, NAME_FIELD);
  }

  /** The name is a binding, not an operand. */
  static override holdsUncachedNode(body: QueryCSENode['body'], level: number): boolean {
    return super.holdsUncachedNode(body.body, level);
  }

  /** Maps the body; the name is a binding. */
  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    return this.mapField('body', map, arg);
  }
}

/** One `WITH`-clause item: a derived table or a scalar binding. */
export type QueryWithEntryNode = QueryCTENode | QueryCSENode;

/** SQL-standard window-frame units. */
type QueryWindowFrameUnit =
  | { rows: Record<string, never> }
  | { range: Record<string, never> }
  | { groups: Record<string, never> };

/** One boundary in a SQL window frame. */
export type QueryWindowFrameBound =
  | { unbounded_preceding: Record<string, never> }
  | { preceding: { offset: QueryExpressionNode } }
  | { current_row: Record<string, never> }
  | { following: { offset: QueryExpressionNode } }
  | { unbounded_following: Record<string, never> };

/** A single-boundary frame or a `BETWEEN … AND …` frame. */
type QueryWindowFrameExtent =
  | { single: QueryWindowFrameBound }
  | { between: { start: QueryWindowFrameBound; end: QueryWindowFrameBound } };

/** SQL-standard frame exclusion. */
type QueryWindowFrameExclusion =
  | { current_row: Record<string, never> }
  | { group: Record<string, never> }
  | { ties: Record<string, never> }
  | { no_others: Record<string, never> };

/** A complete SQL window-frame clause. */
export interface QueryWindowFrame {
  unit: QueryWindowFrameUnit;
  extent: QueryWindowFrameExtent;
  exclusion?: QueryWindowFrameExclusion;
}

/** A render-boundary `<expression> OVER (…)` node emitted by `StructuredQuery` lowering. */
export class QueryRenderedWindowNode extends QueryNodeBase<
  'window',
  {
    expression: QueryExpressionNode;
    partition_by?: QueryExpressionNode[];
    order_by?: QuerySortItemNode[];
  }
> {
  constructor(body: QueryRenderedWindowNode['body']) {
    super('window', body);
  }

  /** A window. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.window;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.window(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { expression, partition_by, order_by } = this.body;
    return test(expression, arg) || someOf(partition_by, test, arg) || someOf(order_by, test, arg);
  }
}

/** A structural SQL window specification used by `OVER` and named-window declarations. */
export class QueryWindowNode extends QueryNodeBase<
  'window_specification',
  {
    existing_window?: QueryWindowReferenceNode;
    partition_by?: QueryExpressionNode[];
    order_by?: QuerySortItemNode[];
    frame?: QueryWindowFrame;
  }
> {
  constructor(body: QueryWindowNode['body']) {
    super('window_specification', body);
  }

  /** A window. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.window;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.window_specification(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { existing_window, partition_by, order_by, frame } = this.body;
    if (
      someIn(existing_window, test, arg) ||
      someOf(partition_by, test, arg) ||
      someOf(order_by, test, arg)
    ) {
      return true;
    }
    if (frame === undefined) {
      return false;
    }
    const { extent } = frame;
    return 'single' in extent
      ? someIn(boundOffset(extent.single), test, arg)
      : someIn(boundOffset(extent.between.start), test, arg) ||
          someIn(boundOffset(extent.between.end), test, arg);
  }
}

/** A reference to a window declared by the enclosing SELECT. */
export class QueryWindowReferenceNode extends QueryLeafNode<
  'window_reference',
  { name: QueryUnqualifiedIdentifierNode }
> {
  constructor(body: QueryWindowReferenceNode['body']) {
    super('window_reference', body);
  }

  /** Passes the name to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.name);
  }

  /** A window. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.window;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.window_reference(this, arg, context);
  }

  /** The payload writes the name inline; see {@link writeNamesInline}. */
  static override writePayload(text: QueryNodeText, body: QueryWindowReferenceNode['body']): void {
    writeNamesInline(text, body, NAME_FIELD);
  }

  /** The text key of the name. */
  static override textKey(body: QueryWindowReferenceNode['body']): string | undefined {
    return identifierTextKey(body.name);
  }
}

/** A named window declared by a SELECT `WINDOW` clause. */
export class QueryNamedWindowNode extends QueryNodeBase<
  'named_window',
  {
    name: QueryUnqualifiedIdentifierNode;
    window: QueryWindowNode;
  }
> {
  constructor(body: QueryNamedWindowNode['body']) {
    super('named_window', body);
  }

  /** A window. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.window;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.named_window(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.window];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.window, arg);
  }

  /** The payload writes the name inline; see {@link writeNamesInline}. */
  static override writePayload(text: QueryNodeText, body: QueryNamedWindowNode['body']): void {
    writeNamesInline(text, body, NAME_FIELD);
  }

  /** The name is a binding, not an operand. */
  static override holdsUncachedNode(body: QueryNamedWindowNode['body'], level: number): boolean {
    return super.holdsUncachedNode(body.window, level);
  }

  /** Maps the window; the name is a binding. */
  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    return this.mapField('window', map, arg);
  }
}

/** (9) An expression with a SQL `OVER` clause. */
export class QueryOverNode extends QueryNodeBase<
  'over',
  {
    expression: QueryExpressionNode;
    window: QueryWindowNode | QueryWindowReferenceNode;
  }
> {
  constructor(body: QueryOverNode['body']) {
    super('over', body);
  }

  /** A window. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.window;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.over(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression, this.body.window];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg) || test(this.body.window, arg);
  }
}

/**
 * SQL-standard comparison and boolean infix operators. `is_distinct_from`
 * and `is_not_distinct_from` are the null-safe comparisons (SQL:2003
 * feature T151): two nulls compare as not distinct, and a null beside a
 * value as distinct, so a join on nullable keys pairs the null rows. Each
 * dialect prints its own spelling (`IS NOT DISTINCT FROM`, `<=>`, `IS`).
 */
export type QueryBinaryOperator =
  | { add: Record<string, never> }
  | { subtract: Record<string, never> }
  | { multiply: Record<string, never> }
  | { divide: Record<string, never> }
  | { concatenate: Record<string, never> }
  | { equal: Record<string, never> }
  | { not_equal: Record<string, never> }
  | { less_than: Record<string, never> }
  | { less_than_or_equal: Record<string, never> }
  | { greater_than: Record<string, never> }
  | { greater_than_or_equal: Record<string, never> }
  | { is_distinct_from: Record<string, never> }
  | { is_not_distinct_from: Record<string, never> }
  | { and: Record<string, never> }
  | { or: Record<string, never> };

/** A parenthesized binary expression. */
export class QueryBinaryNode extends QueryNodeBase<
  'binary',
  {
    left: QueryExpressionNode;
    operator: QueryBinaryOperator;
    right: QueryExpressionNode;
  }
> {
  constructor(body: QueryBinaryNode['body']) {
    super('binary', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.binary(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.left, this.body.right];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.left, arg) || test(this.body.right, arg);
  }

  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    const { left, right } = this.body;
    const mappedLeft = map(left, arg) as QueryExpressionNode;
    const mappedRight = map(right, arg) as QueryExpressionNode;
    return mappedLeft === left && mappedRight === right
      ? this
      : this.withBody({ ...this.body, left: mappedLeft, right: mappedRight });
  }

  static override writePayload(text: QueryNodeText, body: QueryBinaryNode['body']): void {
    const { left, operator, right } = body;
    text.ascii('{"left":');
    text.child(left);
    text.ascii(',"operator":{');
    for (const name in operator) {
      text.string(name);
    }
    text.ascii(':{}}');
    text.ascii(',"right":');
    text.child(right);
    text.ascii('}');
  }
}

/** SQL-standard prefix operators. */
export type QueryUnaryOperator =
  | { plus: Record<string, never> }
  | { minus: Record<string, never> }
  | { not: Record<string, never> };

/** A parenthesized unary expression. */
export class QueryUnaryNode extends QueryNodeBase<
  'unary',
  {
    operator: QueryUnaryOperator;
    expression: QueryExpressionNode;
  }
> {
  constructor(body: QueryUnaryNode['body']) {
    super('unary', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.unary(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg);
  }
}

/** One `WHEN … THEN …` branch in a `CASE` expression. */
export interface QueryCaseBranch {
  when: QueryExpressionNode;
  then: QueryExpressionNode;
}

/** SQL COALESCE evaluates arguments in order and returns the first non-NULL value. */
export class QueryCoalesceNode extends QueryNodeBase<
  'coalesce',
  { expressions: QueryExpressionNode[] }
> {
  constructor(body: QueryCoalesceNode['body']) {
    super('coalesce', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.coalesce(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.expressions);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.expressions, test, arg);
  }
}

/** A searched or simple SQL `CASE` expression. */
export class QueryCaseNode extends QueryNodeBase<
  'case',
  {
    operand?: QueryExpressionNode;
    branches: QueryCaseBranch[];
    else?: QueryExpressionNode;
  }
> {
  constructor(body: QueryCaseNode['body']) {
    super('case', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.case(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { operand, branches, else: otherwise } = this.body;
    if (someIn(operand, test, arg)) {
      return true;
    }
    for (let index = 0; index < branches.length; index++) {
      const branch = branches[index]!;
      if (test(branch.when, arg) || test(branch.then, arg)) {
        return true;
      }
    }
    return someIn(otherwise, test, arg);
  }
}

/** A SQL `CAST` expression using a logical or native target type. */
export class QueryCastNode extends QueryNodeBase<
  'cast',
  {
    expression: QueryExpressionNode;
    type: QueryParamType;
  }
> {
  constructor(body: QueryCastNode['body']) {
    super('cast', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.cast(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg);
  }
}

/** Units represented by an interval literal; dialect support may differ. */
export type QueryIntervalUnit =
  'year' | 'month' | 'week' | 'day' | 'hour' | 'minute' | 'second' | 'millisecond';

/**
 * A single-unit interval: a count of `unit` as a number, or as the `UInt32`
 * placeholder named `placeholder`, whose value the plan binds.
 */
export class QueryIntervalLiteralNode extends QueryLeafNode<
  'interval_literal',
  { value: number; unit: QueryIntervalUnit } | { placeholder: string; unit: QueryIntervalUnit }
> {
  constructor(body: QueryIntervalLiteralNode['body']) {
    super('interval_literal', body);
  }

  /** An interval whose count is a placeholder. */
  static override ownKinds(body: QueryIntervalLiteralNode['body']): number {
    return 'placeholder' in body ? NodeKinds.placeholder : 0;
  }

  /** The body is data. */
  static override bodyKinds(_body: QueryIntervalLiteralNode['body']): number {
    return 0;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.interval_literal(this, arg, context);
  }

  /** Returns the unit and value, using `null` for a non-finite value, or the unit and the placeholder name. */
  static override textKey(body: QueryIntervalLiteralNode['body']): string {
    if ('placeholder' in body) {
      return `${body.unit} {${body.placeholder}}`;
    }
    const { value, unit } = body;
    return `${unit} ${Number.isFinite(value) ? String(value) : 'null'}`;
  }

  /** The body holds no nodes. */
  override mapChildren<A>(_map: QueryChildMap<A>, _arg: A): this {
    return this;
  }
}

/** A bracket subscript expression. The operand type and SQL dialect determine lookup semantics. */
export class QuerySubscriptNode extends QueryNodeBase<
  'subscript',
  {
    expression: QueryExpressionNode;
    index: QueryExpressionNode;
  }
> {
  constructor(body: QuerySubscriptNode['body']) {
    super('subscript', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.subscript(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression, this.body.index];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg) || test(this.body.index, arg);
  }
}

/** An explicit SQL row-value constructor. */
export class QueryRowNode extends QueryNodeBase<'row', { expressions: QueryExpressionNode[] }> {
  constructor(body: QueryRowNode['body']) {
    super('row', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.row(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.expressions);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.expressions, test, arg);
  }
}

/** A structural SELECT used as a scalar value. */
export class QueryScalarSubqueryNode extends QueryNodeBase<
  'scalar_subquery',
  { query: QueryQueryExpressionNode }
> {
  constructor(body: QueryScalarSubqueryNode['body']) {
    super('scalar_subquery', body);
  }

  /** A subquery. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.subquery;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.scalar_subquery(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.query];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.query, arg);
  }
}

/** A SQL function name, optionally qualified by catalog and schema identifiers. */
export type QueryFunctionName = string | string[];

/** An ordinary SQL function invocation. Aggregate-specific grammar uses a separate node. */
export class QueryFunctionCallNode extends QueryNodeBase<
  'function_call',
  {
    name: QueryFunctionName;
    arguments: QueryExpressionNode[];
  }
> {
  constructor(body: QueryFunctionCallNode['body']) {
    super('function_call', body);
  }

  /** A function call. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.functionCall;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.function_call(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.arguments);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.arguments, test, arg);
  }

  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    const args = this.body.arguments;
    const mapped = mapNodes(args, map, arg) as QueryExpressionNode[];
    return mapped === args ? this : this.withBody({ ...this.body, arguments: mapped });
  }

  static override writePayload(text: QueryNodeText, body: QueryFunctionCallNode['body']): void {
    const { name, arguments: args } = body;
    text.ascii('{"name":');
    if (typeof name === 'string') {
      text.string(name);
    } else {
      text.payload(name, true);
    }
    text.ascii(',"arguments":');
    if (Array.isArray(args)) {
      text.ascii('[');
      for (let index = 0; index < args.length; index++) {
        if (index > 0) {
          text.ascii(',');
        }
        text.child(args[index]!);
      }
      text.ascii(']');
    } else {
      // A list slot of a prepared template body.
      text.payload(args, true);
    }
    text.ascii('}');
  }
}

/**
 * A table function call in relation position, such as ClickHouse's
 * `merge('system', '^query_log')` or `clusterAllReplicas(c, system.query_log)`.
 * The arguments are expression nodes. The dialect's
 * {@link QueryCatalogs.tableFunctionTable} names the argument that holds the
 * table the call reads; the other arguments are scalar values.
 */
export class QueryTableFunctionNode extends QueryNodeBase<
  'table_function',
  {
    name: string;
    arguments: QueryExpressionNode[];
  }
> {
  constructor(body: QueryTableFunctionNode['body']) {
    super('table_function', body);
  }

  /** A table function. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.tableFunction;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.table_function(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.arguments);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.arguments, test, arg);
  }

  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    const args = this.body.arguments;
    const mapped = mapNodes(args, map, arg) as QueryExpressionNode[];
    return mapped === args ? this : this.withBody({ ...this.body, arguments: mapped });
  }

  /** Writes the payload of a function call with the same name and arguments. */
  static override writePayload(text: QueryNodeText, body: QueryTableFunctionNode['body']): void {
    QueryFunctionCallNode.writePayload(text, body);
  }
}

/** SQL-standard set quantifier for aggregate arguments and query results. */
export type QuerySetQuantifier =
  { all: Record<string, never> } | { distinct: Record<string, never> };

/** The argument form of an aggregate call. */
export type QueryAggregateArguments =
  | { star: Record<string, never> }
  | { expressions: QueryExpressionNode[]; quantifier?: QuerySetQuantifier };

/**
 * A SQL aggregate invocation, including ordered-set, filtered, and parametric
 * aggregates. `star` represents the special `COUNT(*)` argument form.
 */
export class QueryAggregateCallNode extends QueryNodeBase<
  'aggregate_call',
  {
    name: QueryFunctionName;
    /**
     * Constant arguments that configure the aggregate, separate from the
     * per-row `arguments`: the level `0.95` of ClickHouse's
     * `quantile(0.95)(x)`. A dialect without this form lowers the functions
     * it can map and refuses the rest. An empty array is an empty list.
     */
    parameters?: QueryExpressionNode[];
    arguments: QueryAggregateArguments;
    within_group?: QuerySortItemNode[];
    filter?: QueryExpressionNode;
  }
> {
  constructor(body: QueryAggregateCallNode['body']) {
    super('aggregate_call', body);
  }

  /** An aggregate call. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.aggregate;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.aggregate_call(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { parameters, arguments: args, within_group, filter } = this.body;
    return (
      someOf(parameters, test, arg) ||
      ('expressions' in args && someOf(args.expressions, test, arg)) ||
      someOf(within_group, test, arg) ||
      someIn(filter, test, arg)
    );
  }
}

/** A SQL-standard `LIKE` predicate with optional negation and escape character. */
export class QueryLikeNode extends QueryNodeBase<
  'like',
  {
    expression: QueryExpressionNode;
    pattern: QueryExpressionNode;
    negated?: boolean;
    escape?: QueryExpressionNode;
  }
> {
  constructor(body: QueryLikeNode['body']) {
    super('like', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.like(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    const { expression, pattern, escape } = this.body;
    return escape === undefined ? [expression, pattern] : [expression, pattern, escape];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { expression, pattern, escape } = this.body;
    return test(expression, arg) || test(pattern, arg) || someIn(escape, test, arg);
  }
}

/** The value list or structural subquery on the right side of an `IN` predicate. */
export type QueryInSource =
  { values: { expressions: QueryExpressionNode[] } } | { subquery: QueryQueryExpressionNode };

/** A SQL-standard `IN` predicate with optional negation. */
export class QueryInNode<S extends QueryInSource = QueryInSource> extends QueryNodeBase<
  'in',
  {
    expression: QueryExpressionNode;
    source: S;
    negated?: boolean;
  }
> {
  constructor(body: QueryInNode<S>['body']) {
    super('in', body);
  }

  /** An `IN` over a subquery. */
  static override ownKinds(body: QueryInNode['body']): number {
    return 'subquery' in body.source ? NodeKinds.subquery : 0;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.in(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { expression, source } = this.body;
    return (
      test(expression, arg) ||
      ('values' in source
        ? someOf(source.values.expressions, test, arg)
        : test(source.subquery, arg))
    );
  }
}

/** The optional SQL-standard interpretation of the bounds in a `BETWEEN` predicate. */
type QueryBetweenSymmetry =
  { asymmetric: Record<string, never> } | { symmetric: Record<string, never> };

/** A SQL-standard `BETWEEN` predicate with optional negation and bound symmetry. */
export class QueryBetweenNode extends QueryNodeBase<
  'between',
  {
    expression: QueryExpressionNode;
    lower: QueryExpressionNode;
    upper: QueryExpressionNode;
    negated?: boolean;
    symmetry?: QueryBetweenSymmetry;
  }
> {
  constructor(body: QueryBetweenNode['body']) {
    super('between', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.between(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression, this.body.lower, this.body.upper];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return (
      test(this.body.expression, arg) || test(this.body.lower, arg) || test(this.body.upper, arg)
    );
  }
}

/** A SQL-standard `IS NULL` predicate with optional negation. */
export class QueryIsNullNode extends QueryNodeBase<
  'is_null',
  {
    expression: QueryExpressionNode;
    negated?: boolean;
  }
> {
  constructor(body: QueryIsNullNode['body']) {
    super('is_null', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.is_null(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg);
  }
}

/** One unaliased expression in a SELECT list. */
export class QuerySelectExpressionItemNode extends QueryNodeBase<
  'select_item',
  { expression: QueryExpressionNode }
> {
  constructor(body: QuerySelectExpressionItemNode['body']) {
    super('select_item', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.select_item(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg);
  }
}

/** A SELECT-list expression with an output-column alias. */
export class QueryAliasedSelectItemNode extends QueryNodeBase<
  'aliased_select_item',
  {
    item: QuerySelectExpressionItemNode;
    alias: QueryUnqualifiedIdentifierNode;
  }
> {
  constructor(body: QueryAliasedSelectItemNode['body']) {
    super('aliased_select_item', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.aliased_select_item(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.item];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.item, arg);
  }

  /** The payload writes the alias inline; see {@link writeNamesInline}. */
  static override writePayload(
    text: QueryNodeText,
    body: QueryAliasedSelectItemNode['body'],
  ): void {
    writeNamesInline(text, body, ALIAS_FIELD);
  }

  /** The alias is a binding, not an operand. */
  static override holdsUncachedNode(
    body: QueryAliasedSelectItemNode['body'],
    level: number,
  ): boolean {
    return super.holdsUncachedNode(body.item, level);
  }

  /** Maps the item; the alias is a binding. */
  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    return this.mapField('item', map, arg);
  }
}

/** A `*` projection, optionally qualified by a relation path. */
export class QuerySelectStarItemNode extends QueryLeafNode<
  'select_star',
  { qualifier?: QueryIdentifierNode }
> {
  constructor(body: QuerySelectStarItemNode['body']) {
    super('select_star', body);
  }

  /** Passes the qualifier to `mark`. */
  override markInterned(mark: InternedMark): void {
    if (this.body.qualifier !== undefined) {
      mark.node(this.body.qualifier);
    }
  }

  /** A `*` item. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.selectStar;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.select_star(this, arg, context);
  }

  /** The payload writes the qualifier inline; see {@link writeNamesInline}. */
  static override writePayload(text: QueryNodeText, body: QuerySelectStarItemNode['body']): void {
    writeNamesInline(text, body, QUALIFIER_FIELD);
  }

  /** Returns the qualifier's text key, or `\u0000` when there is no qualifier. */
  static override textKey(body: QuerySelectStarItemNode['body']): string | undefined {
    const { qualifier } = body;
    return qualifier === undefined ? '\u0000' : identifierTextKey(qualifier);
  }

  /** The qualifier is not an operand. */
  override mapChildren<A>(_map: QueryChildMap<A>, _arg: A): this {
    return this;
  }
}

export type QuerySelectItemNode =
  QuerySelectExpressionItemNode | QueryAliasedSelectItemNode | QuerySelectStarItemNode;

/** One item of a select list: a select item, its text, or an invocation of a select item template. */
export type QuerySelectListItemNode =
  | QuerySelectItemNode
  | QuerySyntaxNode<'select_item'>
  | QueryInvocationNode<QuerySelectListItemNode>;

/** SQL-standard ordering direction. */
export type QuerySortDirection = { asc: Record<string, never> } | { desc: Record<string, never> };

/** Explicit null placement for an ORDER BY item. */
export type QueryNullsOrder = { first: Record<string, never> } | { last: Record<string, never> };

/** One expression in an ORDER BY clause. */
export class QuerySortNode extends QueryNodeBase<
  'sort',
  {
    expression: QueryExpressionNode;
    direction?: QuerySortDirection;
    nulls?: QueryNullsOrder;
  }
> {
  constructor(body: QuerySortNode['body']) {
    super('sort', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.sort(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg);
  }

  /** `ORDER BY ALL` stays raw: the word is the clause, which a dialect would read as an identifier. */
  protected override parseIn(context: ParseContext): void {
    if (!isOrderByAllSort(this)) {
      super.parseIn(context);
    }
  }
}

/** One `ORDER BY` item: a sort, or its text. */
export type QuerySortItemNode = QuerySortNode | QuerySyntaxNode<'sort_item'>;

/** One grouping set. An empty expression list is the SQL-standard grand-total set `()`. */
export class QueryGroupingSet extends QueryNodeBase<'expressions', QueryExpressionNode[]> {
  constructor(body: QueryGroupingSet['body']) {
    super('expressions', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.expressions(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body, test, arg);
  }
}

/** A `GROUPING SETS` grouping element. */
export class QueryGroupingSetsNode extends QueryNodeBase<
  'grouping_sets',
  { sets: QueryGroupingSetNode[] }
> {
  constructor(body: QueryGroupingSetsNode['body']) {
    super('grouping_sets', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.grouping_sets(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.sets);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.sets, test, arg);
  }
}

/** A `ROLLUP` grouping element. */
export class QueryRollupNode extends QueryNodeBase<'rollup', { elements: QueryGroupingSet[] }> {
  constructor(body: QueryRollupNode['body']) {
    super('rollup', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.rollup(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.elements);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.elements, test, arg);
  }
}

/** A `CUBE` grouping element. */
export class QueryCubeNode extends QueryNodeBase<'cube', { elements: QueryGroupingSet[] }> {
  constructor(body: QueryCubeNode['body']) {
    super('cube', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.cube(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.elements);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.elements, test, arg);
  }
}

export type QueryGroupingElementNode =
  | QueryExpressionNode
  | QueryGroupingSetsNode
  | QueryRollupNode
  | QueryCubeNode
  | QuerySyntaxNode<'grouping_element'>;

/**
 * The grouping elements of a select's `GROUP BY`, in order. The body is the
 * list, or a list slot of a template in its place. The key hashes the body as
 * other payloads do, without the fold of {@link QueryListNode}.
 */
export class QueryGroupByClauseNode extends QueryNodeListBase<
  'group_by_clause',
  QueryGroupingElementNode,
  QueryGroupingElementNode[]
> {
  constructor(body: QueryGroupByClauseNode['body']) {
    super('group_by_clause', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.group_by_clause(this, arg, context);
  }

  static is(value: unknown): value is QueryGroupByClauseNode {
    return value instanceof QueryGroupByClauseNode;
  }
}

/** A grouping set nested in `GROUPING SETS`. */
export type QueryGroupingSetNode =
  QueryGroupingSet | QueryGroupingSetsNode | QueryRollupNode | QueryCubeNode;

/** Constructor input for one grouping set; a bare expression is a one-expression set. */
export type QueryOrdinaryGroupingSetInput = QueryExpressionNode | QueryExpressionNode[];

/** Constructor input for a set nested in `GROUPING SETS`. */
export type QueryGroupingSetInput =
  QueryOrdinaryGroupingSetInput | QueryGroupingSetsNode | QueryRollupNode | QueryCubeNode;

/** A relation with a SQL correlation name. */
export class QueryAliasedRelationNode extends QueryNodeBase<
  'aliased_relation',
  {
    relation: QueryUnaliasedRelationNode;
    alias: QueryUnqualifiedIdentifierNode;
    columns?: string[];
  }
> {
  constructor(body: QueryAliasedRelationNode['body']) {
    super('aliased_relation', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.aliased_relation(this, arg, context);
  }

  override children(): readonly QueryNode[] {
    return [this.body.relation];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.relation, arg);
  }

  /** The payload writes the alias inline; see {@link writeNamesInline}. */
  static override writePayload(text: QueryNodeText, body: QueryAliasedRelationNode['body']): void {
    writeNamesInline(text, body, ALIAS_FIELD);
  }

  /** The alias is a binding, not an operand. */
  static override holdsUncachedNode(
    body: QueryAliasedRelationNode['body'],
    level: number,
  ): boolean {
    return super.holdsUncachedNode(body.relation, level);
  }

  /** Maps the relation; the alias is a binding. */
  override mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    return this.mapField('relation', map, arg);
  }
}

/** A SQL-standard conditional join predicate. */
export type QueryJoinCondition = { on: QueryExpressionNode } | { using: { columns: string[] } };

/** The operands and condition shared by conditional join kinds. */
export interface QueryConditionalJoin {
  left: QueryRelationNode;
  right: QueryRelationNode;
  condition: QueryJoinCondition;
}

/** The operands of a cross join. */
interface QueryCrossJoin {
  left: QueryRelationNode;
  right: QueryRelationNode;
}

/** SQL-standard join kinds. */
export type QueryJoin =
  | { inner: QueryConditionalJoin }
  | { left: QueryConditionalJoin }
  | { right: QueryConditionalJoin }
  | { full: QueryConditionalJoin }
  | { cross: QueryCrossJoin };

/** A binary SQL join relation. */
export class QueryJoinNode extends QueryNodeBase<'join', QueryJoin> {
  constructor(body: QueryJoinNode['body']) {
    super('join', body);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.join(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { body: join } = this;
    if ('cross' in join) {
      return test(join.cross.left, arg) || test(join.cross.right, arg);
    }
    const sides =
      'inner' in join
        ? join.inner
        : 'left' in join
          ? join.left
          : 'right' in join
            ? join.right
            : join.full;
    return (
      test(sides.left, arg) ||
      test(sides.right, arg) ||
      ('on' in sides.condition && test(sides.condition.on, arg))
    );
  }
}

/** A relation that has not yet received a correlation name. */
export type QueryUnaliasedRelationNode =
  QueryTableNode | QueryJoinNode | QuerySyntaxNode<'from_clause'>;

/** A table source, aliased relation, or recursively joined relation. */
export type QueryRelationNode =
  QueryUnaliasedRelationNode | QueryAliasedRelationNode | QueryInvocationNode<QueryRelationNode>;

/**
 * A non-negative row count, optionally supplied through a parameter, a number
 * literal (the value of a template's literal slot), or raw SQL escape hatch.
 */
export type QueryRowCount =
  | number
  | QueryParamNode
  | QueryPlaceholderNode
  | QuerySyntaxNode<'expression'>
  | QueryLiteralNode<Extract<QueryLiteral, { number: unknown }>>;

/** A structural SQL `WITH` clause shared by query expressions. */
export interface QueryWithClause {
  recursive?: boolean;
  entries: QueryWithEntryNode[];
}

/**
 * A structural SQL SELECT. Expressions and relations remain nodes through
 * analysis; rendering adds clause syntax only at the final SQL boundary.
 *
 * `offset` and `fetch` use the SQL-standard row-limiting vocabulary. The
 * renderer emits `OFFSET … ROWS` / `FETCH FIRST … ROWS ONLY`.
 */
export class QuerySelectNode extends QueryNodeBase<
  'select',
  {
    with?: QueryWithClause;
    quantifier?: QuerySetQuantifier;
    items: QuerySelectListItemNode[];
    from?: QueryRelationNode;
    where?: QueryExpressionNode;
    group_by?: QueryGroupByClauseNode;
    having?: QueryExpressionNode;
    named_windows?: QueryNamedWindowNode[];
    order_by?: QuerySortItemNode[];
    offset?: QueryRowCount;
    fetch?: { count: QueryRowCount };
    context?: QueryRenderContext;
  }
> {
  constructor(body: QuerySelectNode['body']) {
    super('select', body);
  }

  /** A query level, and one with a level context. */
  static override ownKinds(body: QuerySelectNode['body']): number {
    return body.context === undefined ? NodeKinds.level : NodeKinds.level | NodeKinds.levelContext;
  }

  static override closedBody(body: QuerySelectNode['body'], below: number): boolean {
    return closedLevelBody(body, below);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.select(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someSelectChild(this.body, true, test, arg);
  }

  /** Parses every clause; the row counts and the level context keep their text. */
  protected override parseIn(context: ParseContext): void {
    parseClauses(this.body, QueryNodeBase.parseChild, context);
  }
}

/** One row in a SQL `VALUES` query. */
interface QueryValuesRow {
  expressions: QueryExpressionNode[];
}

/** A SQL table-value constructor. */
export class QueryValuesNode extends QueryNodeBase<'values', { rows: QueryValuesRow[] }> {
  constructor(body: QueryValuesNode['body']) {
    super('values', body);
  }

  /** A query level. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.level;
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.values(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const { rows } = this.body;
    for (let index = 0; index < rows.length; index++) {
      if (someOf(rows[index]!.expressions, test, arg)) {
        return true;
      }
    }
    return false;
  }
}

/** SQL-standard set-operation kinds. */
export type QuerySetOperator =
  | { union: Record<string, never> }
  | { intersect: Record<string, never> }
  | { except: Record<string, never> };

/**
 * A binary query expression composed with a SQL set operator. `context` marks
 * it as a compile level, as it does on a select: a set operation the frame
 * runtime nests with its own window, resolution and filters.
 */
export class QuerySetOperationNode extends QueryNodeBase<
  'set_operation',
  {
    with?: QueryWithClause;
    left: QueryQueryExpressionNode;
    operator: QuerySetOperator;
    quantifier?: QuerySetQuantifier;
    right: QueryQueryExpressionNode;
    order_by?: QuerySortItemNode[];
    offset?: QueryRowCount;
    fetch?: { count: QueryRowCount };
    context?: QueryRenderContext;
  }
> {
  constructor(body: QuerySetOperationNode['body']) {
    super('set_operation', body);
  }

  /** A query level, and one with a level context. */
  static override ownKinds(body: QuerySetOperationNode['body']): number {
    return body.context === undefined ? NodeKinds.level : NodeKinds.level | NodeKinds.levelContext;
  }

  static override closedBody(body: QuerySetOperationNode['body'], below: number): boolean {
    return closedLevelBody(body, below);
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.set_operation(this, arg, context);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    const operation = this.body;
    return (
      someOf(operation.with?.entries, test, arg) ||
      test(operation.left, arg) ||
      test(operation.right, arg) ||
      someOf(operation.order_by, test, arg) ||
      someIn(rowCountNode(operation.offset), test, arg) ||
      someIn(rowCountNode(operation.fetch?.count), test, arg)
    );
  }

  /** Parses the WITH clause, the operands, and the sorts; the row counts and the level context keep their text. */
  protected override parseIn(context: ParseContext): void {
    parseClauses(this.body, QueryNodeBase.parseChild, context);
  }
}

/**
 * Parses the nodes of the clauses of a level's `body` in place. The row
 * counts and the level context are left as they are.
 */
function parseClauses(
  body: QueryLevelNode['body'],
  parse: QueryChildMap<ParseContext>,
  context: ParseContext,
): void {
  for (const key in body) {
    if (Object.hasOwn(body, key) && !UNPARSED_CLAUSES.has(key)) {
      // A map that returns each node it parses builds nothing.
      mapNodes((body as Record<string, unknown>)[key], parse, context);
    }
  }
}

/** The fields of a select or set operation that {@link parseClauses} leaves as they are. */
const UNPARSED_CLAUSES: ReadonlySet<string> = new Set(['offset', 'fetch', 'context']);

/** The statements that can carry a compile level's context. */
export type QueryLevelNode = QuerySelectNode | QuerySetOperationNode;

/**
 * Whether a level with `body` is closed: its context is absent or
 * structural ({@link isStructuralLevelContext}), and every node in the body
 * is closed. The empty context marks a subquery level, a context with only
 * a parameter scope a compiled nested level, and a context with a
 * {@link QueryRenderContext.level} a level that reads an execution's values;
 * none holds a compile input. A
 * context with another field holds the window, filters or another input of
 * one compile.
 */
function closedLevelBody(body: QueryLevelNode['body'], below: number): boolean {
  const { context } = body;
  if (context !== undefined && !isStructuralLevelContext(context)) {
    return false;
  }
  return QueryNodeBase.closedBody(body, below);
}

export function isLevelNode(node: QueryNode): node is QueryLevelNode {
  return node.kind === 'select' || node.kind === 'set_operation';
}

/** The level context a select or set operation carries, if any, read through template invocations. */
export function levelContext(input: QueryNode): QueryRenderContext | undefined {
  // A prepared body's context slot is returned as the context, as the body holds it.
  return levelContextIn(input, NodeContext.empty) as QueryRenderContext | undefined;
}

/**
 * {@link levelContext} of `input` read in `environment`: a slot or an
 * invocation reads as the node it stands for, and a context slot as its
 * value. A context slot that no entered invocation declares is returned as is.
 */
export function levelContextIn(
  input: QueryNode,
  environment: NodeContext,
): QueryRenderContext | QuerySlotNode | undefined {
  // A walk reads most nodes as themselves, so only a slot or an invocation pays for a read.
  let node = input;
  let levelEnvironment = environment;
  if (QuerySlotNode.is(input) || QueryInvocationNode.is(input)) {
    ({ node, environment: levelEnvironment } = environment.read(input));
  }
  if (node.kind !== 'select' && node.kind !== 'set_operation') {
    return undefined;
  }
  const context: QueryRenderContext | QuerySlotNode | undefined = node.body.context;
  if (!QuerySlotNode.is(context)) {
    return context;
  }
  const declaring = levelEnvironment.declaring(context);
  // A context slot is bound to a level context or to nothing.
  return declaring === undefined
    ? context
    : (declaring.arguments[context.body.index] as QueryRenderContext | undefined);
}

/** The node with `context` as its level context; a node that cannot carry one is returned as is. */
export function withLevelContext(node: QueryNode, context: QueryRenderContext): QueryNode {
  const read = NodeRead.of(node);
  const level = read.node;
  // An invocation stands for the level it reads as; the new level goes out inside its invocations.
  if (level.kind === 'select') {
    return read.environment.wrap(new QuerySelectNode({ ...level.body, context }));
  }
  if (level.kind === 'set_operation') {
    return read.environment.wrap(new QuerySetOperationNode({ ...level.body, context }));
  }
  return node;
}

/**
 * `node`, an invocation whose prepared body is a select or set operation
 * whose context is a slot of the invocation's template, with `context` as
 * that slot's value: one invocation of the same prepared body. Every level
 * of the body that reads the slot reads the new value, so a caller passes a
 * level whose nested levels no longer read it, such as a compiled level.
 * `undefined` for any other node.
 */
export function withContextArgument(
  node: QueryNode,
  context: QueryRenderContext | undefined,
): QueryNode | undefined {
  if (!QueryInvocationNode.is(node)) {
    return undefined;
  }
  const level = node.prepared;
  if (!isLevelNode(level)) {
    return undefined;
  }
  const slot = level.body.context;
  if (!QuerySlotNode.is(slot) || !node.template.declares(slot)) {
    return undefined;
  }
  const args = node.arguments.slice();
  args[slot.body.index] = context;
  return new QueryInvocationNode({ template: node.template, prepared: level, arguments: args });
}

/** Structural query expressions that produce a relation. */
export type QueryQueryExpressionNode =
  | QuerySelectNode
  | QueryValuesNode
  | QuerySetOperationNode
  | QueryInvocationNode<QueryQueryExpressionNode>;

/** Aligns timestamps using explicit interval and timezone expressions. */
interface QueryTimeBucketMacro {
  time_bucket: {
    source: QueryExpressionNode;
    interval: QueryIntervalLiteralNode;
    timezone: QueryExpressionNode;
  };
}

/**
 * The predicate `source >= start AND source < end`. `start` and `end` hold
 * epoch milliseconds, as an `int64` parameter or a number literal.
 */
interface QueryTimerangeMacro {
  timerange: { source: QueryExpressionNode; start: QueryExpressionNode; end: QueryExpressionNode };
}

/**
 * A timestamp expression in the dialect's millisecond-precision type, in the
 * time zone that the `timezone` string expression names.
 */
interface QueryTimestampMacro {
  timestamp: { source: QueryExpressionNode; timezone: QueryExpressionNode };
}

/** A bucket width in milliseconds, held by `interval` as a number literal. */
interface QueryTimeIntervalMacro {
  time_interval: { interval: QueryExpressionNode };
}

/**
 * The epoch-millisecond number of a temporal expression. Each dialect owns
 * the SQL spelling and the executor lowering; the operand is timezone-free
 * by definition.
 */
interface QueryEpochMillisMacro {
  epoch_millis: { source: QueryExpressionNode };
}

/**
 * The temporal moment of an epoch-millisecond integer expression, the
 * inverse of `epoch_millis`. Each dialect owns the SQL spelling
 * (ClickHouse: `fromUnixTimestamp64Milli(source, 'UTC')`) and the executor
 * lowering; the source must be an integer, so a fractional number is cast
 * first.
 */
interface QueryFromEpochMillisMacro {
  from_epoch_millis: { source: QueryExpressionNode };
}

/**
 * The ISO 8601 UTC string of a temporal expression, in the shape JavaScript
 * `Date.prototype.toISOString` produces (`YYYY-MM-DDTHH:MM:SS.sssZ`). Each
 * dialect owns the SQL spelling and the executor lowering.
 */
interface QueryIsoTimestampMacro {
  iso_timestamp: { source: QueryExpressionNode };
}

/**
 * The lowercase hex-encoded SHA-256 of a UTF-8 string expression. Each
 * dialect owns the SQL spelling and the executor lowering; the two paths
 * hash the same bytes, so composed hash inputs (byte-parity tagged concat)
 * produce identical output on both sides.
 */
interface QuerySha256HexMacro {
  sha256_hex: { source: QueryExpressionNode };
}

/**
 * A string percent-encoded as one route segment, the way
 * `encodeFrameIdSegments` encodes it: `encodeURIComponent` with `@` kept
 * literal. Each dialect owns the SQL spelling. Built with
 * `q.uncached.encodeRouteSegment`; SQL text has no spelling that parses to it.
 */
interface QueryEncodeRouteSegmentMacro {
  encode_route_segment: { source: QueryExpressionNode };
}

/**
 * A list of the element expressions, in order; empty for an empty list.
 * The element type is the elements' common type. Each dialect owns the SQL
 * spelling (ClickHouse: `array(...)`) and the executor lowering.
 */
interface QueryListMacro {
  list: { elements: QueryExpressionNode[] };
}

/** The concatenation of the list expressions, in order (ClickHouse: `arrayConcat`). */
interface QueryListConcatMacro {
  list_concat: { lists: QueryExpressionNode[] };
}

/**
 * The elements of `source` from `offset` on (ClickHouse: `arraySlice`): a
 * positive offset counts from the first element as 1, a negative offset
 * counts from the end, and an offset of 0 yields an empty list. A source
 * shorter than a negative offset yields the whole source.
 */
interface QueryListSliceMacro {
  list_slice: {
    source: QueryExpressionNode;
    offset: QueryLiteralNode<Extract<QueryLiteral, { number: unknown }>>;
  };
}

interface QueryMeasureMacro<M extends QueryMeasure = QueryMeasure> {
  measure: M;
}

/** A `measure` macro node carrying the measure `M`, built with `q.uncached.measure`. */
export class QueryMeasureNode<M extends QueryMeasure = QueryMeasure> extends QueryMacroNode<
  QueryMeasureMacro<M>
> {
  constructor(measure: M) {
    super({ measure });
  }

  override children(): readonly QueryNode[] {
    return childList(this.body.measure.operands);
  }

  override someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body.measure.operands, test, arg);
  }

  /** Lowering expands a measure before any rewrite reads it, so a rewrite keeps the node and its measure. */
  override mapChildren<A>(_map: QueryChildMap<A>, _arg: A): this {
    return this;
  }

  static is(node: unknown): node is QueryMeasureNode {
    return node instanceof QueryMeasureNode;
  }
}

export type QueryMacro =
  | QueryTimeBucketMacro
  | QueryTimerangeMacro
  | QueryTimestampMacro
  | QueryTimeIntervalMacro
  | QueryEpochMillisMacro
  | QueryFromEpochMillisMacro
  | QueryIsoTimestampMacro
  | QuerySha256HexMacro
  | QueryEncodeRouteSegmentMacro
  | QueryListMacro
  | QueryListConcatMacro
  | QueryListSliceMacro
  | QueryMeasureMacro;

/** An authored expression and its JSON pointer in the source document. */
export class AuthoredExpressionNode extends QueryNodeBase<
  'authored',
  { expression: QueryExpressionNode; pointer: string }
> {
  constructor(body: AuthoredExpressionNode['body']) {
    super('authored', body);
  }

  /** An authored expression. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.authored;
  }

  /** An authored node reads as its expression. */
  protected static override readonly transparent = true;

  /** The expression: its structural node. */
  protected override get readsAs(): QueryNodeBase<string, unknown> {
    return this.structuralNode;
  }

  /** `NodeContext.visit` reads an authored node as its expression, so no handler takes it. */
  protected accept<R>(): R {
    throw new TypeError('An authored node reads as its expression and has no visitor handler.');
  }

  override children(): readonly QueryNode[] {
    return [this.body.expression];
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return test(this.body.expression, arg);
  }

  /** The expression without its pointer. */
  override get structuralNode(): QueryExpressionNode {
    return this.body.expression;
  }
}

/** Every node kind. A `slot` node occurs only in a prepared template body. */
export type QueryNode =
  | AuthoredExpressionNode
  | QueryParamNode
  | QueryNativeNode
  | QueryIdentifierNode
  | QueryLiteralNode
  | QuerySyntaxNode
  | QueryPlaceholderNode
  | QueryMacroNode
  | QueryCTENode
  | QueryCSENode
  | QueryRenderedWindowNode
  | QueryWindowNode
  | QueryWindowReferenceNode
  | QueryNamedWindowNode
  | QueryOverNode
  | QueryBinaryNode
  | QueryUnaryNode
  | QueryCoalesceNode
  | QueryCaseNode
  | QueryCastNode
  | QueryIntervalLiteralNode
  | QuerySubscriptNode
  | QueryRowNode
  | QueryScalarSubqueryNode
  | QueryFunctionCallNode
  | QueryAggregateCallNode
  | QueryLikeNode
  | QueryInNode
  | QueryBetweenNode
  | QueryIsNullNode
  | QuerySelectItemNode
  | QuerySortNode
  | QueryGroupingSetNode
  | QueryAliasedRelationNode
  | QueryTableFunctionNode
  | QueryGroupByClauseNode
  | QueryListNode
  | QueryJoinNode
  | QuerySelectNode
  | QueryValuesNode
  | QuerySetOperationNode
  | QuerySlotNode
  | QueryInvocationNode;

/**
 * Nodes valid in a value position (a macro operand, an interpolation). A
 * subquery (`structured` / `select` / `query`) is statement-level, not a value,
 * so it is excluded. `concat` is the universal glue and is permitted (e.g. to
 * assemble a multi-part expression). A `window` is a value expression
 * (`<expr> OVER (…)`), so it is included.
 *
 * Wider than {@link QueryValueExpressionNode}: this is what a *position*
 * admits, that is what an *authored* value expression lowers to.
 */
export type QueryExpressionNode =
  | AuthoredExpressionNode
  | QueryParamNode
  | QueryNativeNode
  | QueryIdentifierNode
  | QueryLiteralNode
  | QuerySyntaxNode<'expression' | 'name'>
  | QueryPlaceholderNode
  | QueryMacroNode
  | QueryRenderedWindowNode
  | QueryOverNode
  | QueryBinaryNode
  | QueryUnaryNode
  | QueryCoalesceNode
  | QueryCaseNode
  | QueryCastNode
  | QueryIntervalLiteralNode
  | QuerySubscriptNode
  | QueryRowNode
  | QueryScalarSubqueryNode
  | QueryFunctionCallNode
  | QueryAggregateCallNode
  | QueryLikeNode
  | QueryInNode
  | QueryBetweenNode
  | QueryIsNullNode
  | QueryInvocationNode<QueryExpressionNode>;

/**
 * What an authored {@link QueryValueExpression} lowers to: one dialect-quoted
 * name, or raw dialect SQL. The two readings a value position offers, and the
 * only two — nothing about a name or a SQL string is inferred from its text.
 */
export type QueryValueExpressionNode = QueryIdentifierNode | QuerySyntaxNode<'expression'>;

/**
 * Every variant key of {@link QueryExpressionNode}. A `Record` over the key
 * union rather than a list, so a variant added to the union is a compile error
 * here until it is named.
 */
const QUERY_EXPRESSION_NODE_KEYS: Readonly<Record<QueryExpressionNode['kind'], true>> = {
  param: true,
  native: true,
  identifier: true,
  literal: true,
  syntax: true,
  placeholder: true,
  authored: true,
  macro: true,
  window: true,
  over: true,
  binary: true,
  unary: true,
  coalesce: true,
  case: true,
  cast: true,
  interval_literal: true,
  subscript: true,
  row: true,
  scalar_subquery: true,
  function_call: true,
  aggregate_call: true,
  like: true,
  in: true,
  between: true,
  is_null: true,
  invocation: true,
};

/** Recognizes a grammar kind admitted in expression position. */
export function isQueryExpressionKind(kind: string): kind is QueryExpressionNode['kind'] {
  return kind in QUERY_EXPRESSION_NODE_KEYS;
}

/** Whether a syntax leaf of `position` is an expression: expression text or a name. */
function isExpressionPosition(position: QuerySyntaxPosition): boolean {
  return position === 'expression' || position === 'name';
}

/** Returns true when `value` is a query node with an expression kind. */
export function isQueryExpressionNode(value: unknown): value is QueryExpressionNode {
  if (!(value instanceof QueryNodeBase)) {
    return false;
  }
  // Check the expression kind of an invocation's bound root, which reading its shape builds no root for.
  const node = value.kind === 'invocation' ? invocationRootShape(value as QueryNode) : value;
  return (
    node instanceof QueryNodeBase &&
    isQueryExpressionKind(node.kind) &&
    (node.kind !== 'syntax' || isExpressionPosition((node as QuerySyntaxNode).body.syntax.position))
  );
}

/** Returns true when `value` is a query node. */
export function isQueryNode(value: unknown): value is QueryNode {
  return value instanceof QueryNodeBase && !(value instanceof QueryObjectNode);
}

/** Whether `value` is a literal node. */
export function isLiteralNode(value: unknown): value is QueryLiteralNode {
  return isQueryNode(value) && value.kind === 'literal';
}

/**
 * The kinds whose node class is determined by kind and body. A slot node also
 * carries its owner, and an invocation node its template and slot values.
 */
type QueryNodeClassKind = Exclude<QueryNode['kind'], 'slot' | 'invocation'>;

/** The node of kind `K`. */
type QueryNodeOfKind<K extends QueryNodeClassKind> = Extract<QueryNode, { kind: K }>;

/** The kinds with one node class. The class of an identifier depends on its body. */
type QuerySingleClassKind = Exclude<QueryNodeClassKind, 'identifier'>;

/**
 * The class of each kind with one node class. Omitting a kind of
 * {@link QueryNode} other than `slot`, `invocation`, or `identifier` is a type error.
 */
const QUERY_NODE_CLASSES: {
  readonly [K in QuerySingleClassKind]: new (
    body: QueryNodeOfKind<K>['body'],
  ) => QueryNodeOfKind<K>;
} = {
  authored: AuthoredExpressionNode,
  param: QueryParamNode,
  native: QueryNativeNode,
  literal: QueryLiteralNode,
  syntax: QuerySyntaxNode,
  placeholder: QueryPlaceholderNode,
  macro: QueryMacroNode,
  cte: QueryCTENode,
  cse: QueryCSENode,
  window: QueryRenderedWindowNode,
  window_specification: QueryWindowNode,
  window_reference: QueryWindowReferenceNode,
  named_window: QueryNamedWindowNode,
  over: QueryOverNode,
  binary: QueryBinaryNode,
  unary: QueryUnaryNode,
  coalesce: QueryCoalesceNode,
  case: QueryCaseNode,
  cast: QueryCastNode,
  interval_literal: QueryIntervalLiteralNode,
  subscript: QuerySubscriptNode,
  row: QueryRowNode,
  scalar_subquery: QueryScalarSubqueryNode,
  function_call: QueryFunctionCallNode,
  aggregate_call: QueryAggregateCallNode,
  like: QueryLikeNode,
  in: QueryInNode,
  between: QueryBetweenNode,
  is_null: QueryIsNullNode,
  select_item: QuerySelectExpressionItemNode,
  aliased_select_item: QueryAliasedSelectItemNode,
  select_star: QuerySelectStarItemNode,
  sort: QuerySortNode,
  expressions: QueryGroupingSet,
  grouping_sets: QueryGroupingSetsNode,
  rollup: QueryRollupNode,
  cube: QueryCubeNode,
  aliased_relation: QueryAliasedRelationNode,
  table_function: QueryTableFunctionNode,
  group_by_clause: QueryGroupByClauseNode,
  node_list: QueryListNode,
  join: QueryJoinNode,
  select: QuerySelectNode,
  values: QueryValuesNode,
  set_operation: QuerySetOperationNode,
};

/**
 * The class of a node of `kind` with `body`, for code that builds a node of a
 * kind it reads at runtime. Its constructor takes a body of that kind's
 * shape. An `identifier` kind yields {@link QueryUnqualifiedIdentifierNode}
 * for a string body and {@link QueryQualifiedIdentifierNode} for a path. A
 * `macro` kind yields {@link QueryMacroNode}, also for a measure body. Throws
 * a `TypeError` for `slot`, `invocation`, and kinds outside the query grammar.
 */
export function queryNodeClass(kind: string, body: unknown): new (body: unknown) => QueryNode {
  if (kind === 'identifier') {
    // A one-name path is not an identifier body; `q.uncached.ident` reads it as a name.
    return (
      typeof body === 'string' ? QueryUnqualifiedIdentifierNode : QueryQualifiedIdentifierNode
    ) as new (body: unknown) => QueryNode;
  }
  if (!Object.hasOwn(QUERY_NODE_CLASSES, kind)) {
    throw new TypeError(`No query node class for the kind ${JSON.stringify(kind)}.`);
  }
  return QUERY_NODE_CLASSES[kind as QuerySingleClassKind] as new (body: unknown) => QueryNode;
}

/** The only own key of `value`, or `undefined` when it has none or several. */
export function soleKey(value: object): string | undefined {
  let only: string | undefined;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }
    if (only !== undefined) {
      return undefined;
    }
    only = key;
  }
  return only;
}

/**
 * Nodes valid as an unaliased table source: a relation reference
 * (`identifier`), a table function call, raw relation text, or a derived
 * table. A bare value (`param`) or scalar macro is not a relation, so both are
 * excluded. A SELECT `from` accepts the wider {@link QueryRelationNode} union.
 */
export type QueryTableNode =
  | QueryIdentifierNode
  | QueryTableFunctionNode
  | QuerySyntaxNode<'relation' | 'statement' | 'name'>
  | QueryQueryExpressionNode;

function normalizeOrdinaryGroupingSets(
  inputs: QueryOrdinaryGroupingSetInput[],
  make: MakeNode,
): QueryGroupingSet[] {
  return inputs.map((input) => make(QueryGroupingSet, Array.isArray(input) ? input : [input]));
}

function normalizeGroupingSets(
  inputs: QueryGroupingSetInput[],
  make: MakeNode,
): QueryGroupingSetNode[] {
  return inputs.map((input) => {
    if (
      !Array.isArray(input) &&
      (input.kind === 'grouping_sets' || input.kind === 'rollup' || input.kind === 'cube')
    ) {
      return input;
    }
    return normalizeOrdinaryGroupingSets([input], make)[0];
  });
}

/** Builds the node of `NodeClass` with `body`. */
export type MakeNode = <N extends QueryNodeBase<string, unknown>, B>(
  NodeClass: QueryNodeClass<N, B>,
  body: B,
) => N;

/** The constructors of syntax nodes, which build each node with `make`. */
/**
 * The input of a select constructor: a select body whose `group_by` may be
 * the list of grouping elements, which the constructor wraps in a
 * {@link QueryGroupByClauseNode}.
 */
export type QuerySelectInput = Omit<QuerySelectNode['body'], 'group_by'> & {
  group_by?: QueryGroupByClauseNode | QueryGroupingElementNode[];
};

/** The body of a select built from `input`; see {@link QuerySelectInput}. */
function selectBody(input: QuerySelectInput, make: MakeNode): QuerySelectNode['body'] {
  const { group_by: groupBy } = input;
  if (groupBy === undefined || groupBy instanceof QueryGroupByClauseNode || isClauseSlot(groupBy)) {
    return input as QuerySelectNode['body'];
  }
  return { ...input, group_by: make(QueryGroupByClauseNode, groupBy) };
}

/**
 * Whether `value` is a template slot of a `GROUP BY` clause, such as an
 * optional one, which fills the field itself; a slot of grouping elements
 * fills a clause. `query_slot_node.ts` imports this module, so the check
 * reads the body.
 */
function isClauseSlot(value: unknown): boolean {
  if (!(value instanceof QueryNodeBase) || value.kind !== 'slot') {
    return false;
  }
  const { types } = value.body as { types: unknown };
  const present =
    typeof types === 'object' && types !== null && 'optional' in types ? types.optional : types;
  return !(typeof present === 'object' && present !== null && 'list' in present);
}

function syntaxFactories(make: MakeNode) {
  return {
    /** The node of `NodeClass` with `body`, for a caller that builds a node of a class it holds. */
    node: make,
    /** An expression authored in a document at `pointer`; see {@link AuthoredExpressionNode}. */
    authored: (expression: QueryExpressionNode, pointer: string): AuthoredExpressionNode =>
      make(AuthoredExpressionNode, { expression, pointer }),
    /**
     * Create an identifier node: an unqualified identifier for a name or a
     * one-name path, and a qualified identifier for a longer path, e.g.
     * `['db', 'tbl']` → `"db"."tbl"`.
     */
    ident: (identifier: string | string[]): QueryIdentifierNode =>
      typeof identifier === 'string'
        ? make(QueryUnqualifiedIdentifierNode, identifier)
        : identifier.length === 1
          ? make(QueryUnqualifiedIdentifierNode, identifier[0])
          : make(QueryQualifiedIdentifierNode, identifier),

    /** Create the identifier of one name. */
    unqualifiedIdentifier: (name: string): QueryUnqualifiedIdentifierNode =>
      make(QueryUnqualifiedIdentifierNode, name),

    /** Create the identifier of a path of two or more names. Throws a `TypeError` for a shorter path. */
    qualifiedIdentifier: (parts: string[]): QueryQualifiedIdentifierNode =>
      make(QueryQualifiedIdentifierNode, parts),

    /** Create a literal node from a {@link QueryLiteral}. */
    literal: (literal: QueryLiteral): QueryLiteralNode => make(QueryLiteralNode, literal),

    /** Create a numeric literal. A string is kept as written; a number is formatted by `String`. */
    number: (
      value: number | string,
    ): QueryLiteralNode<Extract<QueryLiteral, { number: unknown }>> =>
      make(QueryLiteralNode<Extract<QueryLiteral, { number: unknown }>>, {
        number: { text: typeof value === 'string' ? value : String(value) },
      }),

    /** Create a string literal from its decoded value. */
    string: (value: string): QueryLiteralNode<Extract<QueryLiteral, { string: unknown }>> =>
      make(QueryLiteralNode<Extract<QueryLiteral, { string: unknown }>>, {
        string: { value },
      }),

    /** Create a boolean literal. */
    bool: (value: boolean): QueryLiteralNode<Extract<QueryLiteral, { bool: unknown }>> =>
      make(QueryLiteralNode<Extract<QueryLiteral, { bool: unknown }>>, {
        bool: { value },
      }),

    /** Create a `NULL` literal. */
    null: (): QueryLiteralNode<Extract<QueryLiteral, { null: unknown }>> =>
      make(QueryLiteralNode<Extract<QueryLiteral, { null: unknown }>>, { null: {} }),

    /** Create a `{name:Type}` placeholder whose value the plan binds by `name`. */
    placeholder: (name: string, type: QueryParamType): QueryPlaceholderNode =>
      make(QueryPlaceholderNode, { name, type }),

    /** Align timestamps using explicit inputs that can be template slots. */
    timeBucket: (
      source: QueryExpressionNode,
      interval: QueryIntervalLiteralNode,
      timezone: QueryExpressionNode,
    ): QueryMacroNode => make(QueryMacroNode, { time_bucket: { source, interval, timezone } }),

    /** A `source >= start AND source < end` predicate over epoch-millisecond bounds. */
    timerange: (
      source: QueryExpressionNode,
      start: QueryExpressionNode,
      end: QueryExpressionNode,
    ): QueryMacroNode => make(QueryMacroNode, { timerange: { source, start, end } }),

    /** A timestamp in millisecond precision in the time zone that `timezone` names. */
    timestamp: (source: QueryExpressionNode, timezone: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { timestamp: { source, timezone } }),

    /** A bucket width in milliseconds, held by `interval`. */
    timeInterval: (interval: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { time_interval: { interval } }),

    /** Create a macro node from a dialect-agnostic instruction. */
    macro: (macro: QueryMacro): QueryMacroNode => make(QueryMacroNode, macro),

    /** Create a `WITH`-clause item node with an optional output-column list and `MATERIALIZED` flag. */
    cte: (
      name: QueryUnqualifiedIdentifierNode,
      body: QueryNode,
      options: { columns?: string[]; materialized?: boolean } = {},
    ): QueryCTENode =>
      make(QueryCTENode, {
        name,
        ...(options.columns !== undefined ? { columns: options.columns } : {}),
        ...(options.materialized === true ? { materialized: true } : {}),
        body,
      }),

    /** Create a `WITH`-clause scalar binding: `<body> AS <name>`. */
    cse: (name: QueryUnqualifiedIdentifierNode, body: QueryExpressionNode): QueryCSENode =>
      make(QueryCSENode, { name, body }),

    /** Create the existing renderable window-expression node used by `StructuredQuery` lowering. */
    window: (window: QueryRenderedWindowNode['body']): QueryRenderedWindowNode =>
      make(QueryRenderedWindowNode, window),

    /** Create a structural SQL window specification. */
    windowSpecification: (window_specification: QueryWindowNode['body']): QueryWindowNode =>
      make(QueryWindowNode, window_specification),

    /** Reference a named window from an `OVER` clause or another window specification. */
    windowReference: (name: QueryUnqualifiedIdentifierNode): QueryWindowReferenceNode =>
      make(QueryWindowReferenceNode, { name }),

    /** Create one named SELECT-window declaration. */
    namedWindow: (
      name: QueryUnqualifiedIdentifierNode,
      window: QueryWindowNode,
    ): QueryNamedWindowNode => make(QueryNamedWindowNode, { name, window }),

    /** Apply a window specification or named-window reference to an expression. */
    over: (
      expression: QueryExpressionNode,
      window: QueryWindowNode | QueryWindowReferenceNode,
    ): QueryOverNode => make(QueryOverNode, { expression, window }),

    /** Create a parenthesized SQL-standard comparison or boolean binary expression. */
    binary: (
      left: QueryExpressionNode,
      operator: QueryBinaryOperator,
      right: QueryExpressionNode,
    ): QueryBinaryNode => make(QueryBinaryNode, { left, operator, right }),

    /** Create a parenthesized SQL-standard prefix expression. */
    unary: (operator: QueryUnaryOperator, expression: QueryExpressionNode): QueryUnaryNode =>
      make(QueryUnaryNode, { operator, expression }),

    /** Create a searched or simple SQL `CASE` expression. */
    coalesce: (expressions: QueryExpressionNode[]): QueryCoalesceNode =>
      make(QueryCoalesceNode, { expressions }),
    case: (value: QueryCaseNode['body']): QueryCaseNode => make(QueryCaseNode, value),

    /** Create a SQL `CAST` expression. */
    cast: (expression: QueryExpressionNode, type: QueryParamType): QueryCastNode =>
      make(QueryCastNode, { expression, type }),

    /** Read a temporal expression as its epoch-millisecond number (via the `epoch_millis` macro). */
    epochMillis: (source: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { epoch_millis: { source } }),

    /** Read an epoch-millisecond integer expression as a temporal moment (via the `from_epoch_millis` macro). */
    fromEpochMillis: (source: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { from_epoch_millis: { source } }),

    /**
     * Read a temporal expression as its ISO 8601 UTC string
     * (`YYYY-MM-DDTHH:MM:SS.sssZ`, via the `iso_timestamp` macro).
     */
    isoTimestamp: (source: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { iso_timestamp: { source } }),

    /** Hash a UTF-8 string expression as lowercase SHA-256 hex (via the `sha256_hex` macro). */
    sha256Hex: (source: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { sha256_hex: { source } }),

    /** Percent-encode a string as one route segment (via the `encode_route_segment` macro). */
    encodeRouteSegment: (source: QueryExpressionNode): QueryMacroNode =>
      make(QueryMacroNode, { encode_route_segment: { source } }),

    /** A list of the element expressions (via the `list` macro). */
    list: (elements: QueryExpressionNode[]): QueryMacroNode =>
      make(QueryMacroNode, { list: { elements } }),

    /** The concatenation of the list expressions (via the `list_concat` macro). */
    listConcat: (lists: QueryExpressionNode[]): QueryMacroNode =>
      make(QueryMacroNode, { list_concat: { lists } }),

    /** The elements of a list from a 1-based or negative offset on (via the `list_slice` macro). */
    listSlice: (source: QueryExpressionNode, offset: number): QueryMacroNode =>
      make(QueryMacroNode, {
        list_slice: {
          source,
          offset: make(QueryLiteralNode<Extract<QueryLiteral, { number: unknown }>>, {
            number: { text: String(offset) },
          }),
        },
      }),

    /** Create a single-unit interval literal. */
    interval: (value: number, unit: QueryIntervalUnit): QueryIntervalLiteralNode =>
      make(QueryIntervalLiteralNode, { value, unit }),

    /** An interval of `unit` whose count is the `UInt32` placeholder named `placeholder`. */
    intervalPlaceholder: (placeholder: string, unit: QueryIntervalUnit): QueryIntervalLiteralNode =>
      make(QueryIntervalLiteralNode, { placeholder, unit }),

    /** Create a bracket subscript expression. */
    subscript: (expression: QueryExpressionNode, index: QueryExpressionNode): QuerySubscriptNode =>
      make(QuerySubscriptNode, { expression, index }),

    /** Create an explicit SQL row-value constructor. */
    row: (expressions: QueryExpressionNode[]): QueryRowNode => make(QueryRowNode, { expressions }),

    /** Use a structural SELECT as a scalar value. */
    scalarSubquery: (query: QueryQueryExpressionNode): QueryScalarSubqueryNode =>
      make(QueryScalarSubqueryNode, { query }),

    /** Create an ordinary SQL function invocation. */
    call: (name: QueryFunctionName, args: QueryExpressionNode[] = []): QueryFunctionCallNode =>
      make(QueryFunctionCallNode, { name, arguments: args }),

    /** Create a table function call in relation position. */
    tableFunction: (name: string, args: QueryExpressionNode[]): QueryTableFunctionNode =>
      make(QueryTableFunctionNode, { name, arguments: args }),

    /** Create a `GROUP BY` clause over `elements`. */
    groupBy: (elements: QueryGroupingElementNode[]): QueryGroupByClauseNode =>
      make(QueryGroupByClauseNode, elements),

    /**
     * A list node of `elements`, which a list slot accepts in place of an
     * array; see {@link QueryListNode}. Extend it with `concat`.
     */
    nodeList: <T extends QueryNode>(elements: readonly T[]): QueryListNode<T> =>
      make(QueryListNode<T>, elements),

    /** Create a SQL aggregate invocation. */
    aggregate: (
      name: QueryFunctionName,
      args: QueryAggregateArguments,
      options: Omit<QueryAggregateCallNode['body'], 'name' | 'arguments'> = {},
    ): QueryAggregateCallNode =>
      make(QueryAggregateCallNode, { name, arguments: args, ...options }),

    /** Create a SQL-standard `LIKE` predicate. */
    like: (
      expression: QueryExpressionNode,
      pattern: QueryExpressionNode,
      options: Omit<QueryLikeNode['body'], 'expression' | 'pattern'> = {},
    ): QueryLikeNode => make(QueryLikeNode, { expression, pattern, ...options }),

    /** Create a SQL-standard `IN` predicate over a value list or structural subquery. */
    in: (
      expression: QueryExpressionNode,
      source: QueryInSource,
      options: Omit<QueryInNode['body'], 'expression' | 'source'> = {},
    ): QueryInNode => make(QueryInNode, { expression, source, ...options }),

    /** Create a SQL-standard `BETWEEN` predicate. */
    between: (
      expression: QueryExpressionNode,
      lower: QueryExpressionNode,
      upper: QueryExpressionNode,
      options: Omit<QueryBetweenNode['body'], 'expression' | 'lower' | 'upper'> = {},
    ): QueryBetweenNode => make(QueryBetweenNode, { expression, lower, upper, ...options }),

    /** Create a SQL-standard `IS NULL` predicate. */
    isNull: (
      expression: QueryExpressionNode,
      options: Omit<QueryIsNullNode['body'], 'expression'> = {},
    ): QueryIsNullNode => make(QueryIsNullNode, { expression, ...options }),

    /** Add a SQL correlation name to a relation. */
    aliasedRelation: (
      relation: QueryUnaliasedRelationNode,
      alias: QueryUnqualifiedIdentifierNode,
      columns?: string[],
    ): QueryAliasedRelationNode =>
      make(
        QueryAliasedRelationNode,
        columns === undefined ? { relation, alias } : { relation, alias, columns },
      ),

    /** Create a SQL-standard binary join relation. */
    join: (join: QueryJoin): QueryJoinNode => make(QueryJoinNode, join),

    /** Create one unaliased SELECT-list expression. */
    selectItem: (expression: QueryExpressionNode): QuerySelectExpressionItemNode =>
      make(QuerySelectExpressionItemNode, { expression }),

    /** Add an output-column alias to a SELECT-list expression. */
    aliasedSelectItem: (
      item: QuerySelectExpressionItemNode,
      alias: QueryUnqualifiedIdentifierNode,
    ): QueryAliasedSelectItemNode => make(QueryAliasedSelectItemNode, { item, alias }),

    /** Create a `*` SELECT item, optionally qualified by a relation name or path. */
    selectStar: (qualifier?: QueryIdentifierNode): QuerySelectStarItemNode =>
      make(QuerySelectStarItemNode, qualifier === undefined ? {} : { qualifier }),

    /** Create one ORDER BY item. */
    sort: (
      expression: QueryExpressionNode,
      options: Omit<QuerySortNode['body'], 'expression'> = {},
    ): QuerySortNode => make(QuerySortNode, { expression, ...options }),

    /** Create a SQL-standard `GROUPING SETS` grouping element. */
    groupingSets: (sets: QueryGroupingSetInput[]): QueryGroupingSetsNode =>
      make(QueryGroupingSetsNode, { sets: normalizeGroupingSets(sets, make) }),

    /** Create a SQL-standard `ROLLUP` grouping element. */
    rollup: (elements: QueryOrdinaryGroupingSetInput[]): QueryRollupNode =>
      make(QueryRollupNode, { elements: normalizeOrdinaryGroupingSets(elements, make) }),

    /** Create a SQL-standard `CUBE` grouping element. */
    cube: (elements: QueryOrdinaryGroupingSetInput[]): QueryCubeNode =>
      make(QueryCubeNode, { elements: normalizeOrdinaryGroupingSets(elements, make) }),

    /** An expression that `dialect` wrote in another spelling than the standard one; see {@link QueryNativeNode}. */
    native: (node: QueryExpressionNode, dialect: SQLDialect): QueryNativeNode =>
      make(QueryNativeNode, { node, dialect }),

    /** Create a structural SELECT node. */
    select: (input: QuerySelectInput): QuerySelectNode => {
      const select = selectBody(input, make);
      return select.context === undefined
        ? make(QuerySelectNode, select)
        : new QuerySelectNode(select);
    },

    /** Create a SQL table-value constructor. */
    values: (rows: QueryExpressionNode[][]): QueryValuesNode =>
      make(QueryValuesNode, { rows: rows.map((expressions) => ({ expressions })) }),

    /** Compose two query expressions with a SQL set operator. */
    setOperation: (setOperation: QuerySetOperationNode['body']): QuerySetOperationNode =>
      setOperation.context === undefined
        ? make(QuerySetOperationNode, setOperation)
        : new QuerySetOperationNode(setOperation),

    /** `expression AS alias`. */
    selectItemAs: (alias: string, expression: QueryExpressionNode): QueryAliasedSelectItemNode =>
      make(QueryAliasedSelectItemNode, {
        item: make(QuerySelectExpressionItemNode, { expression }),
        alias: make(QueryUnqualifiedIdentifierNode, alias),
      }),

    /** `name AS name`: the column `name` selected under its own name. */
    columnItem: (name: string): QueryAliasedSelectItemNode =>
      make(QueryAliasedSelectItemNode, {
        item: make(QuerySelectExpressionItemNode, {
          expression: make(QueryUnqualifiedIdentifierNode, name),
        }),
        alias: make(QueryUnqualifiedIdentifierNode, name),
      }),

    /** An ascending `ORDER BY` item. */
    ascending: (expression: QueryExpressionNode): QuerySortNode =>
      make(QuerySortNode, { expression, direction: { asc: {} } }),

    /** A descending `ORDER BY` item. */
    descending: (expression: QueryExpressionNode): QuerySortNode =>
      make(QuerySortNode, { expression, direction: { desc: {} } }),

    /** The left-nested conjunction of `operands`; `true` for no operands. */
    and: (operands: readonly QueryExpressionNode[]): QueryExpressionNode =>
      operands.length === 0
        ? make(QueryLiteralNode<Extract<QueryLiteral, { bool: unknown }>>, {
            bool: { value: true },
          })
        : operands.reduce((left: QueryExpressionNode, right): QueryExpressionNode =>
            make(QueryBinaryNode, { left, operator: { and: {} }, right }),
          ),

    /** `left OR right`. */
    or: (left: QueryExpressionNode, right: QueryExpressionNode): QueryBinaryNode =>
      make(QueryBinaryNode, { left, operator: { or: {} }, right }),

    /** `NOT expression`. */
    not: (expression: QueryExpressionNode): QueryUnaryNode =>
      make(QueryUnaryNode, { operator: { not: {} }, expression }),

    /** `left = right`. */
    equal: (left: QueryExpressionNode, right: QueryExpressionNode): QueryBinaryNode =>
      make(QueryBinaryNode, { left, operator: { equal: {} }, right }),

    /** `expression IS NOT NULL`. */
    isNotNull: (expression: QueryExpressionNode): QueryIsNullNode =>
      make(QueryIsNullNode, { expression, negated: true }),

    /** A searched `CASE` over `branches`, else `otherwise`. */
    when: (branches: QueryCaseBranch[], otherwise: QueryExpressionNode): QueryCaseNode =>
      make(QueryCaseNode, { branches, else: otherwise }),

    /** A simple `CASE` that compares `operand` with each branch's `when` value, else `otherwise`. */
    simpleCase: (
      operand: QueryExpressionNode,
      branches: QueryCaseBranch[],
      otherwise: QueryExpressionNode,
    ): QueryCaseNode => make(QueryCaseNode, { operand, branches, else: otherwise }),

    /**
     * Whether `expression` holds a finite number: `expression IS NOT NULL AND
     * expression - expression = 0`. The subtraction excludes NaN and
     * infinities in SQL and in the in-memory evaluator.
     */
    isFiniteNumber: (expression: QueryExpressionNode): QueryBinaryNode =>
      make(QueryBinaryNode, {
        left: make(QueryIsNullNode, { expression, negated: true }),
        operator: { and: {} },
        right: make(QueryBinaryNode, {
          left: make(QueryBinaryNode, {
            left: expression,
            operator: { subtract: {} },
            right: expression,
          }),
          operator: { equal: {} },
          right: make(QueryLiteralNode<Extract<QueryLiteral, { number: unknown }>>, {
            number: { text: '0' },
          }),
        }),
      }),

    /** `expression OVER (window)`. */
    overWindow: (expression: QueryExpressionNode, window: QueryWindowNode['body']): QueryOverNode =>
      make(QueryOverNode, { expression, window: make(QueryWindowNode, window) }),

    /** The function call `coalesce(expressions)`. */
    coalesceCall: (expressions: readonly QueryExpressionNode[]): QueryFunctionCallNode =>
      make(QueryFunctionCallNode, { name: 'coalesce', arguments: [...expressions] }),

    /** The function call `concat(parts)`. */
    concat: (parts: readonly QueryExpressionNode[]): QueryFunctionCallNode =>
      make(QueryFunctionCallNode, { name: 'concat', arguments: [...parts] }),

    /**
     * The left-nested conjunction of `left IS NOT DISTINCT FROM right` over
     * `pairs`; `true` for no pairs, so a keyless join pairs its single rows.
     */
    notDistinctAll: (
      pairs: readonly (readonly [QueryExpressionNode, QueryExpressionNode])[],
    ): QueryExpressionNode =>
      pairs.length === 0
        ? make(QueryLiteralNode<Extract<QueryLiteral, { bool: unknown }>>, {
            bool: { value: true },
          })
        : pairs
            .map(([left, right]): QueryExpressionNode =>
              make(QueryBinaryNode, { left, operator: { is_not_distinct_from: {} }, right }),
            )
            .reduce((left, right): QueryExpressionNode =>
              make(QueryBinaryNode, { left, operator: { and: {} }, right }),
            ),
  };
}

/** The kind of each node class that a constructor takes a body. */
const NODE_KINDS = new Map<unknown, string>([
  ...Object.entries(QUERY_NODE_CLASSES).map(([kind, NodeClass]): [unknown, string] => [
    NodeClass,
    kind,
  ]),
  [QueryUnqualifiedIdentifierNode, 'identifier'],
  [QueryQualifiedIdentifierNode, 'identifier'],
]);

/**
 * The kind of a node class that an interning table holds. An invocation is
 * compared at the call, because `query_invocation_node.ts` and this module
 * import each other and either can load first.
 */
function internedKind(NodeClass: unknown): string | undefined {
  return NodeClass === QueryInvocationNode
    ? 'invocation'
    : (NODE_KINDS.get(NodeClass) ?? InternedObjectNode.kindOf(NodeClass));
}

/**
 * Builds the {@link InternedObjectNode} of `NodeClass` with `body`, whose
 * derived nodes the builders that offer it build. Both the cached and the
 * uncached builders offer it.
 */
export type ObjectBuild = <N extends InternedObjectNode<string, U>, U>(
  NodeClass: InternedObjectClass<N, U>,
  body: NoInfer<U>,
) => N;

/**
 * Binds `values` into the slots of `template`: the invocation of the
 * template, or what `QueryTemplate.bind` returns for a body of another
 * kind. Both the cached and the uncached builders offer it.
 */
export type TemplateBind = <
  S extends SlotTypes,
  T extends TemplateValue,
  const B extends TemplateValues<S>,
>(
  template: QueryTemplate<S, T>,
  values: B & Record<Exclude<keyof B, keyof S>, never>,
) => TemplateResult<T>;

/**
 * `expression` when it is SQL text or `{ sql }`. Unvalidated input reaches the
 * value constructors, and a leaf would splice `undefined` as an empty span,
 * so the query would fail at the server without saying where the hole is.
 */
function validValueExpression(expression: QueryValueExpression): QueryFragment {
  if (!isQueryFragment(expression)) {
    throw new Error(
      `Invalid value expression: expected SQL text, \`{ sql }\`, or \`{ identifier }\`, got ${JSON.stringify(expression)}.`,
    );
  }
  return expression;
}

/**
 * The cached builders that read the chain of `table` and store in `storage`,
 * `table` or an ancestor of it: one node per exact key and kind. A node is
 * stored only when every node in its body is a node of `storage` or of an
 * ancestor of it, so a node of a table only holds nodes of its chain. A
 * definition node, a resolved node and a module constant build with them; a
 * render or a run builds with {@link uncachedBuilders}, so execution values
 * do not stay in a table.
 */
function cachedBuilders(table: QueryInterningTable, storage: QueryInterningTable) {
  const make: MakeNode =
    storage === table
      ? table.intern
      : (NodeClass, body) => table.internIn(storage, NodeClass, body);
  const bind: TemplateBind = (template, values) => template.bindWith(cached, values);
  const object: ObjectBuild = (NodeClass, body) => make(NodeClass, { body, build: cached });
  const cached = {
    ...syntaxFactories(make),
    /**
     * The interning table whose chain the builders read. Compile code inside
     * a render or a run builds with `layer.uncached`, which reads the same
     * chain and stores nothing.
     */
    layer: table,
    /** The interning table that stores a node or a syntax that the builders create. */
    storage: storage as QueryInterningTable | null,
    /**
     * Leaves of SQL text over the one {@link QuerySyntax} per position and
     * text of the chain, so the same text in two documents shares its reading
     * and facts. A leaf without placeholder values is the syntax's one
     * interned leaf; a leaf with values is new and shares the syntax.
     */
    syntax: syntaxBuilders((position, text) => table.syntaxIn(storage, position, text)),
    /**
     * The invocation of `template` with `values`, interned in `storage`
     * when the template is not derived and its body and the values hold
     * only nodes of the chain (`QueryTemplate.bindWith`). A definition or a
     * module constant binds with it; a run binds uncached.
     */
    bind,
    /**
     * The interned object node of `NodeClass` with `body`, stored in
     * `storage` with the nodes it derives, which these builders build. A body
     * that holds a node outside the chain gets a new node that no table
     * stores (see {@link InternedObjectNode}).
     */
    object,
    /**
     * Builds an authored `QueryValueExpression` as an interned identifier for
     * `{ identifier }` or as an interned expression leaf of its SQL.
     */
    valueExpression: (expression: QueryValueExpression): QueryValueExpressionNode =>
      isQueryIdentifierObject(expression)
        ? cached.ident(expression.identifier)
        : cached.syntax.expression(validValueExpression(expression)),
  };
  return cached;
}

/** The bind of the uncached builders: `QueryTemplate.bind`. */
const uncachedBind: TemplateBind = (template, values) => template.bind(values);

/**
 * The uncached builders of `table`: each returns the node that the chain of
 * the table holds for its body, and otherwise a new node that no table
 * stores.
 */
function uncachedBuilders(table: QueryInterningTable) {
  const object: ObjectBuild = (NodeClass, body) =>
    table.probe(NodeClass, { body, build: uncached });
  const uncached = {
    ...syntaxFactories(table.probe),
    /** The interning table whose chain the builders read. */
    layer: table,
    /** No table stores a node that the builders create. */
    storage: null as QueryInterningTable | null,
    /**
     * A new invocation of `template` with `values`, as `QueryTemplate.bind`
     * builds it, without a lookup.
     */
    bind: uncachedBind,
    /**
     * The object node of `NodeClass` with `body` that the chain of the table
     * holds, or a new node whose derived nodes these builders build.
     */
    object,
    /** Create a bound parameter node. `name` is a preferred placeholder name; the engine de-duplicates if it collides. */
    param: (name: string | undefined, value: unknown, type: QueryParamType): QueryParamNode =>
      new QueryParamNode({ name, value, type }),
    /**
     * Leaves of SQL text over the {@link QuerySyntax} that the table or its
     * parent holds for the position and text, and otherwise over a new syntax
     * that no table stores.
     */
    syntax: syntaxBuilders(
      (position, text) =>
        table.knownSyntax(position, text) ?? new QuerySyntax(position, text, null),
    ),
    /**
     * Lower an authored `QueryValueExpression`: `{ identifier }` becomes one
     * dialect-quoted name, and every other form is an expression leaf of the
     * SQL as written (so `m.MetricName` qualifies and `count()` computes).
     */
    valueExpression: (expression: QueryValueExpression): QueryValueExpressionNode => {
      if (isQueryIdentifierObject(expression)) {
        return uncached.ident(expression.identifier);
      }
      return uncached.syntax.expression(validValueExpression(expression));
    },

    /** Create a measure node for a definition that a layer lowers before rendering. */
    measure: <M extends QueryMeasure>(measure: M): QueryMeasureNode<M> =>
      new QueryMeasureNode(measure),
  };
  return uncached;
}

/** The cached builders of an interning table; see {@link QueryInterningTable.cached}. */
export type CachedQuery = ReturnType<typeof cachedBuilders>;

/** The uncached builders of an interning table; see {@link QueryInterningTable.uncached}. */
export type UncachedQuery = ReturnType<typeof uncachedBuilders>;

/**
 * The builders that a function takes when its caller chooses between the
 * cached and the uncached builders of a table: the constructors both offer
 * with the same type.
 */
export type QueryBuilder = Pick<UncachedQuery, SharedConstructors>;

/**
 * The interning table of the process: the nodes and syntaxes of module
 * constants, which are never released. Every other table reads it first.
 */
const processTable = QueryInterningTable.root(internedKind, {
  cached: cachedBuilders,
  uncached: uncachedBuilders,
});

setNodeProbe(processTable.probe);

/**
 * The node of `NodeClass` with `body` that the process table holds, or a new
 * node that no table stores: the constructor of `q.uncached`.
 */
export const probed: MakeNode = processTable.probe;

/** The leaf builder of one position. */
type SyntaxBuilder<P extends QuerySyntaxPosition> = (fragment: QueryFragment) => QuerySyntaxNode<P>;

/** The syntax of a position and text, interned or not. */
type SyntaxSource = <P extends QuerySyntaxPosition>(position: P, text: string) => QuerySyntax<P>;

/**
 * The leaf builder of `position` over the syntaxes `syntax` returns. A leaf
 * without values of an interned syntax is the syntax's one cached leaf.
 */
function syntaxLeaf<P extends QuerySyntaxPosition>(
  syntax: SyntaxSource,
  position: P,
): SyntaxBuilder<P> {
  return (fragment) => {
    const { sql, parameters } = fragmentParts(fragment);
    const read = syntax(position, sql);
    if (parameters !== undefined) {
      return new QuerySyntaxNode({ syntax: read, parameters });
    }
    const { table } = read;
    return table !== null
      ? read.leaf((kept) =>
          QueryNodeBase.adoptInterned(new QuerySyntaxNode({ syntax: kept }), table.level),
        )
      : new QuerySyntaxNode({ syntax: read });
  };
}

/** The leaf builders over the syntaxes `syntax` returns. */
function syntaxBuilders(syntax: SyntaxSource) {
  const leaf = <P extends QuerySyntaxPosition>(position: P): SyntaxBuilder<P> =>
    syntaxLeaf(syntax, position);
  return {
    /**
     * The syntax of `text` in `position` that the leaves of these builders
     * share: the interned syntax of the chain, which the cached builders
     * store, or a new syntax that no table stores.
     */
    of: syntax,
    /** A value expression, such as `count()` or `x -> x.2`. */
    expression: leaf('expression'),
    /**
     * One table reference without an alias or a join: a table, a table
     * function call, or a parenthesised query, with `FINAL` or `SAMPLE`.
     * Text with an alias or a join stays a leaf and renders as written.
     */
    relation: leaf('relation'),
    /**
     * A query statement. With `context`, the leaf is a level whose render
     * context the select it parses to carries.
     */
    statement: (
      fragment: QueryFragment,
      context?: QueryRenderContext,
    ): QuerySyntaxNode<'statement'> => {
      if (context === undefined) {
        return leaf('statement')(fragment);
      }
      const { sql, parameters } = fragmentParts(fragment);
      return new QuerySyntaxNode({
        syntax: syntax('statement', sql),
        ...(parameters !== undefined && { parameters }),
        context,
      });
    },
    /** One select list item, such as `x AS y` or `* EXCEPT (a)`. */
    selectItem: leaf('select_item'),
    /** One `ORDER BY` item, such as `x DESC NULLS LAST`. */
    sortItem: leaf('sort_item'),
    /** One `GROUP BY` element, such as `ROLLUP(a, b)`. */
    groupingElement: leaf('grouping_element'),
    /** A name, such as `db.events` or `{table:Identifier}`. */
    name: leaf('name'),
    /**
     * `FROM` clause text with aliases and joins, which a dialect's reduction
     * keeps for a relation it has no node form for, such as an `ARRAY JOIN`.
     * Authored relation text is a `relation` leaf; structure supplies its
     * alias and joins.
     */
    fromClause: leaf('from_clause'),
  };
}

/** The text of `fragment` and its placeholder values; an empty values object is none. */
function fragmentParts(fragment: QueryFragment): {
  sql: string;
  parameters: Record<string, QueryFragmentParameterValue> | undefined;
} {
  if (typeof fragment === 'string') {
    return { sql: fragment, parameters: undefined };
  }
  const { sql, parameters } = fragment;
  return {
    sql,
    parameters:
      parameters === undefined || Object.keys(parameters).length === 0 ? undefined : parameters,
  };
}

/** The constructors that both {@link CachedQuery} and {@link UncachedQuery} offer with the same type. */
export type SharedConstructors = keyof CachedQuery & keyof UncachedQuery;

/**
 * The query node builder of the process. Every construction site states its
 * cache choice. `q.cached` interns nodes in the process table, which is never
 * released, so only module constants build with it. `q.uncached` returns the
 * module constant of a body and otherwise builds a new node on every call.
 * Code that builds for a frame store receives the builders of the store's
 * table ({@link QueryInterningTable}) as a parameter.
 */
export const q = {
  /** The cached builders of the process table; see {@link QueryInterningTable.cached}. */
  cached: processTable.cached satisfies Pick<UncachedQuery, SharedConstructors>,
  /** The uncached builders of the process table; see {@link QueryInterningTable.uncached}. */
  uncached: processTable.uncached satisfies Pick<CachedQuery, SharedConstructors>,
  /** A new, empty interning table whose parent is the process table. */
  table: (): QueryInterningTable => processTable.child(),
  /** The interning table of the process, whose kept region holds the AST fragments of module constants. */
  process: processTable,
  /** Declare typed slots or reusable dialect-agnostic expression, statement or relation syntax. */
  template: queryTemplate,
};
