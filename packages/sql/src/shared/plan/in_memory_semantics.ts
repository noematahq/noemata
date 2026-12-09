import type { StatementASTDialect } from '../ast/statement_ast_dialect.ts';
import type { InMemoryRuleSettings, InMemoryTypeRules } from './in_memory_type_rules.ts';

/**
 * What the in-memory engine reads the statement ASTs of a dialect with
 * (`QueryRenderer.ast`), under one combination of query settings.
 */
export interface InMemoryStatements {
  /** What a thread reads the dialect's statement ASTs with. */
  readonly dialect: StatementASTDialect;
  /**
   * The settings object that a statement carries to the engine. The dialect
   * has one object for each combination of settings.
   */
  readonly settings: unknown;
}

/**
 * A dialect's semantics as the in-memory engine reproduces them: the reading
 * of its statement ASTs as operations, and the type rules that type them.
 */
export interface InMemorySemantics {
  /** The dialect's typing of in-memory instructions. */
  readonly inMemoryTypeRules: InMemoryTypeRules;

  /** The query settings {@link inMemoryTypeRules} read. */
  readonly inMemoryRuleSettings: InMemoryRuleSettings;

  /** How the in-memory engine receives a statement under these semantics. */
  readonly inMemoryStatements: InMemoryStatements;
}
