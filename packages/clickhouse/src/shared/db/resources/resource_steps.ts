/** A ClickHouse privilege required by an installer statement. */
export type ResourcePrivilege =
  | 'SELECT'
  | 'INSERT'
  | 'CREATE TABLE'
  | 'CREATE VIEW'
  | 'DROP TABLE'
  | 'DROP VIEW'
  | 'ALTER ADD COLUMN'
  | 'ALTER COMMENT COLUMN'
  | 'ALTER MODIFY COLUMN'
  | 'ALTER MATERIALIZE COLUMN'
  | 'ALTER DROP COLUMN'
  | 'ALTER ADD INDEX'
  | 'ALTER MATERIALIZE INDEX'
  | 'ALTER DROP INDEX'
  | 'ALTER ADD PROJECTION'
  | 'ALTER MATERIALIZE PROJECTION'
  | 'ALTER DROP PROJECTION'
  | 'ALTER MODIFY COMMENT'
  | 'ALTER MODIFY TTL';

/**
 * A privilege and its target table or view. A qualified table name includes
 * the database; an unqualified name uses the connection's current database.
 */
export interface ResourceGrant {
  privilege: ResourcePrivilege;
  table: string;
}

/** SQL statement, operator-facing description, and required privileges. */
export interface ResourceStatement {
  sql: string;
  description: string;
  grants: readonly ResourceGrant[];
}

import type { LedgerChange } from './resource_ledger.ts';

/** SQL built from a value known when the step runs, with its description and required privileges. */
export interface ResourceStatementTemplate<T> {
  sql(value: T): string;
  description: string;
  grants: readonly ResourceGrant[];
}

/** A half-open range in epoch milliseconds. */
export interface ResourceTimeRange {
  fromMs: number;
  toMs: number;
}

/**
 * Statements for backfilling an installed object in time chunks.
 */
export interface ResourceBackfill {
  description: string;
  /** Rollup whose uncovered range this backfill fills. */
  object: string;
  /** Returns chunk starts for source days with rows below `toMs`. `nowMs` sets the retention bound. */
  chunks: ResourceStatementTemplate<{ toMs: number; nowMs: number }>;
  /** Chunk width in milliseconds. */
  chunkMs: number;
  /** Builds an insert for a range with a deduplication token. */
  chunk: ResourceStatementTemplate<ResourceTimeRange>;
  /** Builds a ledger change for the filled range. */
  progress(filled: { fromMs: number; complete: boolean }): LedgerChange;
}

/**
 * Instructions for creating a materialized view with a server-time cutover.
 */
export interface ResourceCutover {
  description: string;
  leadMs: number;
  alignMs: number;
  /** Query probe run before view creation, or `null` for a cascade. */
  probe: ResourceStatement | null;
  /** Builds the view creation statement for a cutover. */
  create: ResourceStatementTemplate<number>;
  /** What a retry runs after a view whose creation finished after its cutover. */
  discard: ResourceCutoverDiscard;
  /** Records the cutover and the range that the backfill fills. */
  record(cutoverMs: number): LedgerChange;
}

/** Removes a materialized view and the rows it wrote to its target. */
export interface ResourceCutoverDiscard {
  /** Drops the view. */
  view: ResourceStatement;
  /** Waits for the inserts that started while the view existed. */
  drain: ResourceDrain;
  /** Statements that drop the target and create it again. */
  target: readonly ResourceStatement[];
}

/**
 * Waits until the inserts that were running when the step started have
 * finished. An insert resolves the materialized views of its table when it
 * starts, so an insert that started before a view was dropped can still write
 * to the view's target table.
 */
export interface ResourceDrain {
  description: string;
  grants: readonly ResourceGrant[];
}

/** A drain, which reads `system.processes`. */
export function resourceDrain(description: string): ResourceDrain {
  return { description, grants: [{ privilege: 'SELECT', table: 'system.processes' }] };
}

/** A drain step for `resource`. */
export function drainStep(resource: string, description: string): ResourceStep {
  return { resource, drain: resourceDrain(description) };
}

/** Changes to the ledger of the step's physical table. */
export interface ResourceLedgerChanges {
  description: string;
  changes: readonly LedgerChange[];
}

/** Operations supported by the resource step runner. */
export type ResourceAction =
  | { metadata: ResourceStatement }
  | { cutover: ResourceCutover }
  // `mutation` represents asynchronous database work tracked in the catalog.
  | { mutation: ResourceStatement }
  | { backfill: ResourceBackfill }
  | { ledger: ResourceLedgerChanges }
  | { drain: ResourceDrain }
  | { swap: ResourceStatement };

/** Resource operation associated with its declaration. */
export type ResourceStep = ResourceAction & { resource: string };

/** Operation names used in resource step summaries. */
export type ResourceStepKind =
  'metadata' | 'cutover' | 'mutation' | 'backfill' | 'ledger' | 'drain' | 'swap';

/** Resource step summary and required privileges. */
export interface ResourceStepSummary {
  kind: ResourceStepKind;
  description: string;
  grants: readonly ResourceGrant[];
}

/** Returns the kind, description, and privileges of `step`. */
export function summarizeStep(step: ResourceAction): ResourceStepSummary {
  if ('metadata' in step) {
    const { description, grants } = step.metadata;
    return { kind: 'metadata', description, grants };
  }
  if ('cutover' in step) {
    const { description, probe, create, discard } = step.cutover;
    const statements = [
      ...(probe === null ? [] : [probe]),
      create,
      discard.view,
      discard.drain,
      ...discard.target,
    ];
    return { kind: 'cutover', description, grants: statements.flatMap((s) => s.grants) };
  }
  if ('mutation' in step) {
    const { description, grants } = step.mutation;
    return { kind: 'mutation', description, grants };
  }
  if ('backfill' in step) {
    const { description, chunks, chunk } = step.backfill;
    return { kind: 'backfill', description, grants: [...chunks.grants, ...chunk.grants] };
  }
  if ('ledger' in step) {
    // Ledger writes do not require database privileges.
    return { kind: 'ledger', description: step.ledger.description, grants: [] };
  }
  if ('drain' in step) {
    const { description, grants } = step.drain;
    return { kind: 'drain', description, grants };
  }
  const { description, grants } = step.swap;
  return { kind: 'swap', description, grants };
}

/**
 * Returns whether `step` must finish before publication. Drains must finish
 * before publication when they run between dropping a materialized view and
 * dropping its target.
 */
export function definesSchema(step: ResourceAction): boolean {
  return 'metadata' in step || 'cutover' in step || 'ledger' in step || 'drain' in step;
}

/** A database object kind that a resource declaration installs. */
export type ResourceObjectKind = 'table' | 'rollup' | 'column' | 'index' | 'projection';

/** How a plan changes one object. */
export type ResourceChangeKind = 'create' | 'resume' | 'reinstate' | 'update' | 'remove';

/** One object a plan changes and the declaration that owns it. */
export interface ResourceChange {
  /** The declaration as `<path>#<key>`, or the physical table when no declaration is recorded. */
  resource: string;
  kind: ResourceObjectKind;
  /** The object's physical name. */
  name: string;
  change: ResourceChangeKind;
}
