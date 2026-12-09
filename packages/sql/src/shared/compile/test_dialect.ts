import type { InMemoryStatements } from '../plan/in_memory_semantics.ts';
import type { SQLPlaceholder } from '../placeholders.ts';
import type { ComposedStatement, StatementText } from '../composed_statement.ts';
import type { SQLDialect } from '../sql_dialect.ts';
import type { OpaqueTextFacts } from '../query_parser.ts';
import type { QueryDialect } from '../query_dialect.ts';
import { BaseQueryDialect } from '../query_dialect.ts';
import type { QueryMacroLowerings } from '../query_catalogs.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryNode,
  QuerySyntaxNode,
  RenderedQuery,
} from '../query_node.ts';
import type { QuerySyntax, QuerySyntaxReading } from '../query_syntax.ts';
import { q } from '../query_node.ts';
import { QueryParseError } from '../query_parse_error.ts';

/**
 * A dialect for tests of the structural passes: it reads no text (a statement
 * and an expression stay `raw`, and opaque text has no
 * facts) and knows no function, so a test that reaches text sees the passes
 * fail open. Text-bearing behaviour is tested against a real dialect in its
 * own package.
 */
export class StructuralDialect extends BaseQueryDialect {
  readonly name: SQLDialect;

  /** `name` lets a test tell two dialects apart; the grammar is the same. */
  constructor(name: SQLDialect = 'generic') {
    super();
    this.name = name;
  }

  override columnReferenceOrigins(name: string): readonly string[] {
    return [name];
  }

  parseOrThrow(_build: QueryBuilder, sql: string): QueryNode {
    throw new QueryParseError('StructuralDialect reads no SQL text', sql);
  }

  parseOrRaw(_build: QueryBuilder, sql: string, parameters?: Record<string, unknown>): QueryNode {
    return q.uncached.syntax.statement({ sql, parameters });
  }

  parseExpressionOrThrow(_build: QueryBuilder, sql: string): QueryExpressionNode {
    throw new QueryParseError('StructuralDialect reads no SQL text', sql);
  }

  parseExpressionOrRaw(
    _build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode {
    return q.uncached.syntax.expression({ sql, parameters });
  }

  readSyntax(_syntax: QuerySyntax): QuerySyntaxReading {
    return { unreadable: { reason: 'StructuralDialect reads no SQL text', offset: 0 } };
  }

  parseSyntax(node: QuerySyntaxNode): QueryNode {
    return node;
  }

  textFacts(): OpaqueTextFacts | undefined {
    return undefined;
  }

  formatPlaceholder(name: string, type: string): string {
    return `{${name}:${type}}`;
  }

  scanPlaceholders(): readonly SQLPlaceholder[] {
    return [];
  }

  isAggregateFunction(): boolean {
    return false;
  }

  isPureFunction(): boolean {
    return true;
  }

  isColumnMatcher(): boolean {
    return false;
  }

  readonly macros: QueryMacroLowerings = {
    time_bucket: () => refuseMacro('time_bucket'),
    timerange: () => refuseMacro('timerange'),
    timestamp: () => refuseMacro('timestamp'),
    time_interval: () => refuseMacro('time_interval'),
    epoch_millis: () => refuseMacro('epoch_millis'),
    from_epoch_millis: () => refuseMacro('from_epoch_millis'),
    iso_timestamp: () => refuseMacro('iso_timestamp'),
    sha256_hex: () => refuseMacro('sha256_hex'),
    encode_route_segment: () => refuseMacro('encode_route_segment'),
    list: () => refuseMacro('list'),
    list_concat: () => refuseMacro('list_concat'),
    list_slice: () => refuseMacro('list_slice'),
  };

  render(): RenderedQuery {
    throw new Error('The structural test dialect renders nothing.');
  }

  ast(): ComposedStatement {
    throw new Error('The structural test dialect composes no statement AST.');
  }

  print(): StatementText {
    throw new Error('The structural test dialect renders nothing.');
  }

  get inMemoryStatements(): InMemoryStatements {
    throw new Error('The structural test dialect composes no statement AST.');
  }

  format(sql: string): string {
    return sql;
  }
}

export const structuralDialect = new StructuralDialect();

function refuseMacro(name: keyof QueryMacroLowerings): never {
  throw new Error(`The structural test dialect expands no macro (${name}).`);
}

/**
 * A dialect that reads `overrides` before `base`. Its context names the
 * derived dialect, so node methods read the overrides too.
 */
export function derivedDialect(base: QueryDialect, overrides: Partial<QueryDialect>): QueryDialect {
  const dialect: QueryDialect = Object.assign(Object.create(base) as QueryDialect, overrides);
  return Object.assign(dialect, {
    context: { parser: dialect, catalogs: dialect, renderer: dialect },
  });
}
