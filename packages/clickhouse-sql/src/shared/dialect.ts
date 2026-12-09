import type {
  ComposedStatement,
  StatementASTOptions,
  StatementText,
} from '@noemata/sql/composed_statement.ts';
import type { LevelScoping } from '@noemata/sql/level_frames.ts';
import type {
  QuerySyntax,
  QuerySyntaxReading,
  QuerySyntaxPosition,
} from '@noemata/sql/query_syntax.ts';
import type { TableFunctionTableArgument } from '@noemata/sql/table_function_table.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QuerySyntaxNode,
  QueryLogicalType,
  QueryNode,
  QueryRenderContext,
  QueryRenderOptions,
  RenderedLevel,
  RenderedQuery,
} from '@noemata/sql/query_node.ts';
import { recordQueryCacheLookup } from '@noemata/telemetry';
import type { InMemoryRuleSettings } from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { InMemoryStatements } from '@noemata/sql/plan/in_memory_semantics.ts';
import { keepsText, q } from '@noemata/sql/query_node.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';
import { BaseQueryDialect } from '@noemata/sql/query_dialect.ts';
import type { NodeRead } from '@noemata/sql/node_read.ts';
import { canonicalExpression } from '@noemata/sql/compile/canonical_expression.ts';
import type { OpaqueTextFacts } from '@noemata/sql/query_parser.ts';
import type { Edit, SQLPlaceholder } from '@noemata/sql/placeholders.ts';
import { CLICKHOUSE_TYPE_NAMES } from './logical_type_names.ts';
import {
  CLICKHOUSE_SCOPING,
  clickHouseEngineSettings,
  type ClickHouseEngineSettings,
  type InMemoryClickHouseSettings,
} from './engine/clickhouse_engine_settings.ts';
import { CLICKHOUSE_STATEMENT_AST } from './statement_ast_dialect.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from './in_memory_rules.ts';
import { CLICKHOUSE_CANONICAL_RULES } from './canonical_rules.ts';
import { isAggregateFunction } from './aggregate_functions.ts';
import { hasRelationArguments, tableFunctionTable, isNondeterministicFunction } from './catalog.ts';
import { columnSelection } from './column_selection.ts';
import type { ClickHouseExpression } from './ast.ts';
import { SQLParseError } from './parse_error.ts';
import { parse, parseExpression } from './parser.ts';
import { composeStatementAST } from './compose_statement.ts';
import { printComposedStatement, renderQueryNode } from './render_query_node.ts';
import { parseSyntaxTree, readSyntaxTree, type ClickHousePositionTrees } from './syntax_trees.ts';
import { readClickHouseSyntax, reductionBuilders, reduceSyntaxTree } from './syntax_reading.ts';
import { checkedStatement, checkStatement } from './text_syntax.ts';
import { print } from './print.ts';
import { clickhouseTextFacts, inlineIdentifiers, isColumnMatcher } from './text_facts.ts';
import { NO_PLACEHOLDERS } from './print_marks.ts';
import { scanPlaceholders } from './placeholders.ts';
import { clickhousePlaceholderLiteral } from './placeholder_literal.ts';
import { toQueryExpressionNode, toQueryNode } from './to_query_node.ts';
import { CLICKHOUSE_MACROS } from './expand_macro.ts';

/**
 * The ClickHouse {@link QueryDialect}: the printer for output, the catalogue
 * for function facts, and the time macros lowered to ClickHouse's own
 * functions.
 * @module
 */

/** ClickHouse's `INTERVAL` keyword for each time unit. */
export const CLICKHOUSE_INTERVAL_UNIT: Readonly<Record<string, string>> = {
  milliseconds: 'MILLISECOND',
  seconds: 'SECOND',
  minutes: 'MINUTE',
  hours: 'HOUR',
  days: 'DAY',
  weeks: 'WEEK',
  months: 'MONTH',
  years: 'YEAR',
};

const IN_MEMORY_QUERY_SETTINGS = new Set([
  'join_default_strictness',
  'join_use_nulls',
  'aggregate_functions_null_for_empty',
  'transform_null_in',
  'cast_keep_nullable',
  'enable_global_with_statement',
  'session_timezone',
]);

/**
 * Settings whose nonzero values change query results in ways the in-memory
 * planner does not model. Queries with these deployment settings run in
 * ClickHouse: `prefer_column_name_to_alias`,
 * `least_greatest_legacy_null_behavior`, `limit`, and `offset`.
 */
const UNMODELED_SETTINGS = [
  'prefer_column_name_to_alias',
  'least_greatest_legacy_null_behavior',
  'limit',
  'offset',
];

/** Setting combinations a dialect keeps a variant for; the oldest is replaced first. */
const MAX_SETTING_VARIANTS = 64;

/** The parsed expression, or the leaf of its text and the parse error when parsing fails. */
type ParsedExpression =
  | { node: QueryExpressionNode }
  | { unparseable: { error: QueryParseError; leaf: QuerySyntaxNode<'expression'> } };

export class ClickHouseDialect extends BaseQueryDialect {
  override readonly inMemoryTypeRules = CLICKHOUSE_IN_MEMORY_RULES;
  override readonly inMemoryRuleSettings: InMemoryRuleSettings;
  /** The settings a statement AST of this dialect carries to the in-memory engine. */
  readonly engineSettings: ClickHouseEngineSettings;
  override readonly inMemoryStatements: InMemoryStatements;
  private readonly inMemorySettings: InMemoryClickHouseSettings;

  /** Shares the settings variants of another ClickHouse dialect instance. */
  constructor(inMemorySettings: InMemoryClickHouseSettings = {}, cacheSource?: ClickHouseDialect) {
    super();
    this.inMemorySettings = { ...inMemorySettings };
    this.engineSettings = clickHouseEngineSettings(this.inMemorySettings);
    this.inMemoryStatements = {
      dialect: CLICKHOUSE_STATEMENT_AST,
      settings: this.engineSettings,
    };
    this.inMemoryRuleSettings = this.engineSettings.rules;
    this.variants = cacheSource?.variants ?? new Map();
  }

  override normalizeQuerySetting(
    name: string,
    value: string | number | boolean,
  ): string | number | boolean {
    if (
      name !== 'join_default_strictness' &&
      name !== 'session_timezone' &&
      IN_MEMORY_QUERY_SETTINGS.has(name)
    ) {
      if (value === true || value === '1') {
        return 1;
      }
      if (value === false || value === '0') {
        return 0;
      }
    }
    return value;
  }

  override withQuerySettings(
    settings: Readonly<Record<string, unknown>>,
  ): ClickHouseDialect | undefined {
    // Deployment settings can change results in ways the planner does not model.
    for (const name of UNMODELED_SETTINGS) {
      const value = this.inMemorySettings[name] ?? 0;
      if (value !== 0 && value !== '0' && value !== false) {
        return undefined;
      }
    }
    const overrides: Record<string, string | number | boolean> = {};
    for (const [name, value] of Object.entries(settings)) {
      if (
        !IN_MEMORY_QUERY_SETTINGS.has(name) ||
        (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
      ) {
        return undefined;
      }
      if (
        name !== 'join_default_strictness' &&
        name !== 'session_timezone' &&
        ![0, 1, '0', '1', false, true].includes(value)
      ) {
        return undefined;
      }
      if (
        name === 'join_default_strictness' &&
        (typeof value !== 'string' || !['ALL', 'ANY', ''].includes(value))
      ) {
        return undefined;
      }
      if (name === 'session_timezone') {
        if (typeof value !== 'string') {
          return undefined;
        }
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
        } catch {
          return undefined;
        }
      }
      overrides[name] = this.normalizeQuerySetting(name, value);
    }
    if (Object.keys(overrides).length === 0) {
      return this;
    }
    const merged = { ...this.inMemorySettings, ...overrides };
    const key = JSON.stringify(
      Object.entries(merged)
        .filter(([, value]) => value !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    );
    let variant = this.variants.get(key);
    if (variant === undefined) {
      if (this.variants.size >= MAX_SETTING_VARIANTS) {
        this.variants.delete(this.variants.keys().next().value!);
      }
      variant = new ClickHouseDialect(merged, this);
      this.variants.set(key, variant);
    }
    return variant;
  }

  readonly name = 'clickhouse' as const;

  override readonly scoping: LevelScoping = CLICKHOUSE_SCOPING;

  /**
   * The dialects {@link withQuerySettings} returned, by their sorted
   * in-memory settings. A dialect holds one engine settings object, so the
   * statements with the same settings carry the same object to the engine.
   */
  private readonly variants: Map<string, ClickHouseDialect>;

  override typeName(type: QueryLogicalType): string {
    return CLICKHOUSE_TYPE_NAMES[type];
  }

  parseOrThrow(build: QueryBuilder, sql: string, parameters?: Record<string, unknown>): QueryNode {
    const inlined = inlineIdentifiers(sql, parameters);
    try {
      return parseStatement(inlined, undefined, build);
    } catch (error) {
      if (SQLParseError.is(error)) {
        throw new QueryParseError(error.message, inlined.sql, { cause: error });
      }
      throw error;
    }
  }

  parseOrRaw(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
    levels?: readonly RenderedLevel[],
  ): QueryNode {
    const inlined = inlineIdentifiers(sql, parameters);
    try {
      return parseStatement(inlined, levels, build);
    } catch (error) {
      if (SQLParseError.is(error)) {
        return q.uncached.syntax.statement({ sql: inlined.sql, parameters: inlined.parameters });
      }
      throw error;
    }
  }

  parseExpressionOrThrow(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode {
    if (parameters === undefined) {
      const reading = this.readSyntax(build.syntax.of('expression', sql));
      if ('unreadable' in reading) {
        const cause = SQLParseError.from({ ...reading.unreadable, source: sql });
        throw new QueryParseError(cause.message, sql, { cause });
      }
      return reading.node as QueryExpressionNode;
    }
    const parsed = this.parsedExpression(sql, parameters, build);
    if ('unparseable' in parsed) {
      throw parsed.unparseable.error;
    }
    return parsed.node;
  }

  parseExpressionOrRaw(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode {
    if (parameters === undefined) {
      const leaf = build.syntax.expression(sql);
      const reading = this.readSyntax(leaf.body.syntax);
      return 'node' in reading ? (reading.node as QueryExpressionNode) : leaf;
    }
    const parsed = this.parsedExpression(sql, parameters, build);
    return 'unparseable' in parsed ? parsed.unparseable.leaf : parsed.node;
  }

  readSyntax(syntax: QuerySyntax): QuerySyntaxReading {
    return syntax.reading(this.name, readClickHouseSyntax);
  }

  /**
   * Reads `node`'s text with its values bound. Bound identifiers are inlined
   * first; a text they change is parsed on its own. Any other text reads the
   * tree of its syntax, decoded from the fragment that an interned syntax
   * keeps (`readSyntaxTree`); a text whose reading failed is not parsed
   * again. The result is built with uncached builders, since it holds the
   * values.
   */
  parseSyntax(node: QuerySyntaxNode): QueryNode {
    const { syntax, parameters } = node.body;
    if (parameters === undefined) {
      const reading = this.readSyntax(syntax);
      return 'node' in reading && !keepsText(reading.node, node) ? reading.node : node;
    }
    const inlined = inlineIdentifiers(syntax.text, parameters);
    // A reading holds no bound values, so the reduction reads the tree, which
    // is decoded from the fragment of an interned syntax for each leaf with values.
    const tree =
      inlined.edits.length > 0
        ? parseSyntaxTree(syntax.position, inlined.sql)
        : readSyntaxTree(syntax);
    if ('failure' in tree) {
      return node;
    }
    const reduced = reduceSyntaxTree(
      syntax.position,
      tree.tree as ClickHousePositionTrees[QuerySyntaxPosition],
      {
        ...(inlined.parameters !== undefined && { parameters: inlined.parameters }),
        build: inlined.edits.length > 0 ? q.uncached : reductionBuilders(syntax),
      },
      () => q.uncached.syntax.name({ sql: inlined.sql, parameters: inlined.parameters }),
    );
    return keepsText(reduced, node) ? node : reduced;
  }

  /**
   * Reduces `sql` with the execution bindings. `build` supplies the syntax
   * of the text, and an interned syntax keeps the fragment of its parse,
   * which retains no bound values. When identifier values are inlined into `sql`, parses the
   * resulting text without interning it.
   */
  private parsedExpression(
    sql: string,
    parameters: Record<string, unknown>,
    build: QueryBuilder,
  ): ParsedExpression {
    const inlined = inlineIdentifiers(sql, parameters);
    let parsed: ParsedExpression;
    try {
      let tree: ClickHouseExpression;
      let reduction: QueryBuilder = q.uncached;
      if (inlined.edits.length === 0) {
        // A reading holds no bound values, so a reduction with values reads
        // the tree, decoded from the fragment that an interned syntax keeps.
        const syntax = build.syntax.of('expression', inlined.sql);
        const read = readSyntaxTree(syntax);
        if ('failure' in read) {
          throw SQLParseError.from(read.failure);
        }
        tree = read.tree;
        reduction = reductionBuilders(syntax);
      } else {
        recordQueryCacheLookup('expression', 'bypass');
        tree = parseExpression(inlined.sql);
      }
      parsed = {
        node: toQueryExpressionNode(tree, { parameters: inlined.parameters, build: reduction })
          .node,
      };
    } catch (error) {
      if (!SQLParseError.is(error)) {
        throw error;
      }
      parsed = {
        unparseable: {
          error: new QueryParseError(error.message, inlined.sql, { cause: error }),
          leaf: q.uncached.syntax.expression({ sql: inlined.sql, parameters: inlined.parameters }),
        },
      };
    }
    return parsed;
  }

  /**
   * Bound identifier placeholders are inlined first, since the name they stand
   * for lives in `parameters`, not the text; an identifier placeholder left
   * unbound makes the text unanalysable. Matching is then by token text across
   * every token except a string literal: a name the lexer classifies as a
   * keyword (a scalar called `Timestamp`) still surfaces with its text. The
   * syntax keeps the facts of its text; the facts of a leaf whose identifier
   * values change the text are computed on each call.
   */
  textFacts(node: QuerySyntaxNode): OpaqueTextFacts | undefined {
    return clickhouseTextFacts(node);
  }

  formatPlaceholder(name: string, type: string): string {
    return `{${name}:${type}}`;
  }

  scanPlaceholders(sql: string): readonly SQLPlaceholder[] {
    return sql.includes('{') ? scanPlaceholders(sql) : NO_PLACEHOLDERS;
  }

  override placeholderLiteral(type: string, value: unknown): QueryExpressionNode | undefined {
    return clickhousePlaceholderLiteral(type, value);
  }

  override hasRelationArguments(name: string): boolean {
    return hasRelationArguments(name);
  }

  override tableFunctionTable(name: string): TableFunctionTableArgument | undefined {
    return tableFunctionTable(name);
  }

  override columnReferenceOrigins(name: string): readonly string[] {
    // A quoted dotted name may name a column directly or a subcolumn of any dotted prefix.
    const parts = name.split('.');
    return parts.map((_, index) => parts.slice(0, index + 1).join('.'));
  }

  override columnSelection(
    expression: QueryExpressionNode | NodeRead<QueryExpressionNode>,
    names: readonly string[],
  ): ReturnType<typeof columnSelection> {
    return columnSelection(expression, names);
  }

  isAggregateFunction(name: string): boolean {
    return isAggregateFunction(name);
  }

  /** `arrayJoin` returns one row per array element. */
  isPureFunction(name: string): boolean {
    return !isNondeterministicFunction(name) && name.toLowerCase() !== 'arrayjoin';
  }

  override canonicalExpression(node: QueryExpressionNode): QueryExpressionNode {
    return canonicalExpression(node, CLICKHOUSE_CANONICAL_RULES);
  }

  isColumnMatcher(name: string): boolean {
    return isColumnMatcher(name);
  }

  readonly macros = CLICKHOUSE_MACROS;

  render(node: QueryNode, options?: QueryRenderOptions): RenderedQuery {
    return renderQueryNode(node, options);
  }

  ast(node: QueryNode, options: StatementASTOptions): ComposedStatement {
    return composeStatementAST(node, options, 'executed');
  }

  print(composed: ComposedStatement): StatementText {
    return printComposedStatement(composed);
  }

  format(sql: string): string {
    try {
      return print(parse(sql), { pretty: true });
    } catch (error) {
      if (SQLParseError.is(error)) {
        return sql;
      }
      throw error;
    }
  }
}

/**
 * The statement's `QueryNode`: the reading of its syntax, or a reduction of
 * its tree with the bound values and the contexts of `levels` attached to
 * its nodes. A reduction with `levels` parses the text, and any other reads
 * the tree of the syntax (`readSyntaxTree`).
 */
function parseStatement(
  inlined: ReturnType<typeof inlineIdentifiers>,
  levels: readonly RenderedLevel[] | undefined,
  build: QueryBuilder,
): QueryNode {
  const syntax = build.syntax.of('statement', inlined.sql);
  if (inlined.parameters === undefined && (levels === undefined || levels.length === 0)) {
    const reading = clickhouseDialect.readSyntax(syntax);
    if ('unreadable' in reading) {
      throw SQLParseError.from({ ...reading.unreadable, source: inlined.sql });
    }
    return reading.node;
  }
  // A level is found by the offset of its query, and a decoded tree holds no spans.
  const tree =
    levels !== undefined && levels.length > 0
      ? parseSyntaxTree('statement', inlined.sql)
      : readSyntaxTree(syntax);
  if ('failure' in tree) {
    throw SQLParseError.from(tree.failure);
  }
  return toQueryNode(checkedStatement(checkStatement(tree)), {
    build: reductionBuilders(syntax),
    parameters: inlined.parameters,
    ...(levels !== undefined &&
      levels.length > 0 && { levels: levelsByOffset(levels, inlined.edits) }),
  }).node;
}

/**
 * The contexts of `levels` by their offset in the inlined SQL and kind of
 * query. Inlining an identifier shifts the offsets after it.
 */
function levelsByOffset(
  levels: readonly RenderedLevel[],
  edits: readonly Edit[],
): Map<number, Map<RenderedLevel['kind'], QueryRenderContext>> {
  const byOffset = new Map<number, Map<RenderedLevel['kind'], QueryRenderContext>>();
  for (const { offset, kind, context } of levels) {
    let shifted = offset;
    for (const edit of edits) {
      if (edit.end <= offset) {
        shifted += edit.value.length - (edit.end - edit.start);
      }
    }
    const kinds = byOffset.get(shifted) ?? new Map<RenderedLevel['kind'], QueryRenderContext>();
    kinds.set(kind, context);
    byOffset.set(shifted, kinds);
  }
  return byOffset;
}

/** The ClickHouse dialect without driver settings. */
export const clickhouseDialect = new ClickHouseDialect();
