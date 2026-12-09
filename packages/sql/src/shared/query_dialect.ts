import { STANDARD_SCOPING, type LevelScoping } from './level_frames.ts';
import type { TableFunctionTableArgument } from './table_function_table.ts';
import { q } from './query_node.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryLogicalType,
  QueryNode,
  QueryRenderOptions,
  QuerySyntaxNode,
  RenderedLevel,
  RenderedQuery,
} from './query_node.ts';
import type { QuerySyntax, QuerySyntaxReading } from './query_syntax.ts';
import { canonicalExpression, NO_REORDERING } from './compile/canonical_expression.ts';
import {
  UNSET_RULE_SETTINGS,
  type InMemoryRuleSettings,
  type InMemoryTypeRules,
} from './plan/in_memory_type_rules.ts';
import { STANDARD_IN_MEMORY_RULES } from './plan/type_rules/standard_rules.ts';
import type { SQLPlaceholder } from './placeholders.ts';
import type { SQLDialect } from './sql_dialect.ts';
import type { InMemorySemantics, InMemoryStatements } from './plan/in_memory_semantics.ts';
import type { ColumnSelection, QueryCatalogs, QueryMacroLowerings } from './query_catalogs.ts';
import type { OpaqueTextFacts, QueryParser } from './query_parser.ts';
import type {
  ComposedStatement,
  StatementASTOptions,
  StatementText,
} from './composed_statement.ts';
import type { QueryRenderer } from './query_renderer.ts';
import type { AnalysisContext } from './analysis_context.ts';
// Sets the walk of `QueryNodeBase.freePlaceholders` before any dialect exists.
import './free_placeholders.ts';

/**
 * A database's SQL dialect: its parser, renderer, catalogs, and in-memory
 * semantics, with the settings that select a variant of them.
 */
export interface QueryDialect extends QueryParser, QueryRenderer, QueryCatalogs, InMemorySemantics {
  readonly name: SQLDialect;
  /** The context in which nodes parse and analyse under this dialect. */
  readonly context: AnalysisContext;

  /** Normalize equivalent setting values before requirement comparison and execution. */
  normalizeQuerySetting(name: string, value: string | number | boolean): string | number | boolean;

  /** A dialect using statement overrides, or undefined when local execution cannot honor them. */
  withQuerySettings(settings: Readonly<Record<string, unknown>>): QueryDialect | undefined;
}

/** The SQL-standard type name for each logical type; a dialect overrides the ones it spells differently. */
const STANDARD_TYPE_NAMES: Readonly<Record<QueryLogicalType, string>> = {
  string: 'VARCHAR',
  bool: 'BOOLEAN',
  int32: 'INTEGER',
  int64: 'BIGINT',
  uint32: 'INTEGER',
  uint64: 'BIGINT',
  float64: 'DOUBLE',
  date: 'DATE',
  datetime: 'TIMESTAMP',
  datetime64: 'TIMESTAMP',
  json: 'JSON',
};

/**
 * The parts of a {@link QueryDialect} that are SQL-standard. A dialect extends
 * this and supplies its grammar (`render`, `format`), its placeholder syntax,
 * its function catalogue, and its time macros.
 */
export abstract class BaseQueryDialect implements QueryDialect {
  abstract readonly name: SQLDialect;

  readonly context: AnalysisContext = { parser: this, catalogs: this, renderer: this };

  readonly scoping: LevelScoping = STANDARD_SCOPING;

  normalizeQuerySetting(
    _name: string,
    value: string | number | boolean,
  ): string | number | boolean {
    return value;
  }

  withQuerySettings(settings: Readonly<Record<string, unknown>>): QueryDialect | undefined {
    return Object.keys(settings).length === 0 ? this : undefined;
  }

  /** Dialects must explicitly opt into scalar execution with their own semantics. */
  readonly inMemoryTypeRules: InMemoryTypeRules = STANDARD_IN_MEMORY_RULES;

  readonly inMemoryRuleSettings: InMemoryRuleSettings = UNSET_RULE_SETTINGS;

  abstract readonly inMemoryStatements: InMemoryStatements;

  typeName(type: QueryLogicalType): string {
    return STANDARD_TYPE_NAMES[type];
  }

  abstract parseOrThrow(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryNode;
  abstract parseOrRaw(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
    levels?: readonly RenderedLevel[],
  ): QueryNode;
  abstract parseExpressionOrThrow(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode;
  abstract parseExpressionOrRaw(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode;
  abstract readSyntax(syntax: QuerySyntax): QuerySyntaxReading;
  abstract parseSyntax(node: QuerySyntaxNode): QueryNode;
  abstract textFacts(node: QuerySyntaxNode): OpaqueTextFacts | undefined;
  hasRelationArguments(_name: string): boolean {
    return false;
  }
  tableFunctionTable(_name: string): TableFunctionTableArgument | undefined {
    return undefined;
  }
  columnReferenceOrigins(_name: string): readonly string[] | undefined {
    return undefined;
  }
  columnSelection(
    _expression: QueryExpressionNode,
    _names: readonly string[],
  ): ColumnSelection | undefined {
    return undefined;
  }
  abstract formatPlaceholder(name: string, type: string): string;
  abstract scanPlaceholders(sql: string): readonly SQLPlaceholder[];
  syntaxPlaceholders(syntax: QuerySyntax): readonly SQLPlaceholder[] {
    return syntax.placeholders(this.name, this);
  }
  placeholderLiteral(type: string, value: unknown): QueryExpressionNode | undefined {
    return type === this.typeName('string') && typeof value === 'string'
      ? q.uncached.string(value)
      : undefined;
  }
  abstract isAggregateFunction(name: string): boolean;
  abstract isPureFunction(name: string): boolean;

  /** Removes `native` wrappers only; a dialect reorders operands once its rules are verified. */
  canonicalExpression(node: QueryExpressionNode): QueryExpressionNode {
    return canonicalExpression(node, NO_REORDERING);
  }

  abstract isColumnMatcher(name: string): boolean;
  abstract readonly macros: QueryMacroLowerings;
  abstract render(node: QueryNode, options?: QueryRenderOptions): RenderedQuery;
  abstract ast(node: QueryNode, options: StatementASTOptions): ComposedStatement;
  abstract print(composed: ComposedStatement): StatementText;
  abstract format(sql: string): string;
}
