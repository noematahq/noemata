import { writeFile } from 'node:fs/promises';
import { decodeAST } from '@noemata/clickhouse-sql/ast_encode.ts';
import { printAST } from '@noemata/clickhouse-sql/print_ast.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type { StatementPlan } from '@noemata/sql/plan/query_plan.ts';

/** The plans whose sizes the report estimates. */
const SAMPLES = 5;

/** The characters of SQL text a key keeps. */
const SQL_PREFIX = 200;

/** One statement key: the workflows and kinds that planned it, its SQL text and its decoded tree. */
interface KeyRecord {
  workflows: Set<number>;
  kinds: Set<string>;
  sql: string;
  tree: unknown;
}

/**
 * Records which workflows plan each statement key, its decoded tree and SQL
 * text prefix, each workflow's second-occurrence keys in planning order, and
 * estimated sizes for selected untyped plans. The observer runs through
 * `EngineAccounting.statementObserver` during node-count collection. It keeps
 * one decoded tree per key, so use a separate run when measuring memory.
 */
export class StatementKeys {
  #owner: { index: number; kind: string; tick: number } | null = null;
  readonly #keys = new Map<string, KeyRecord>();
  readonly #sequences = new Map<number, { kind: string; keys: string[] }>();
  readonly #samples: StatementPlan[] = [];

  /** Starts the run of workflow `index` of `kind` in occurrence `tick`, counted from 0. */
  enter(index: number, kind: string, tick: number): void {
    this.#owner = { index, kind, tick };
  }

  /** Ends the run that {@link enter} started. */
  leave(): void {
    this.#owner = null;
  }

  /** Records one planning; see `EngineAccounting.statementObserver`. */
  readonly observe = (key: string, statement: StatementAST, planned: StatementPlan): void => {
    const owner = this.#owner;
    let record = this.#keys.get(key);
    if (record === undefined) {
      record = {
        workflows: new Set(),
        kinds: new Set(),
        sql: printAST(statement, { pretty: false }).sql.slice(0, SQL_PREFIX),
        tree: decodeAST(statement.root, statement.regions),
      };
      this.#keys.set(key, record);
      if ('statement' in planned && this.#samples.length < SAMPLES) {
        this.#samples.push(planned);
      }
    }
    if (owner === null) {
      return;
    }
    record.workflows.add(owner.index);
    record.kinds.add(owner.kind);
    if (owner.tick === 1) {
      let sequence = this.#sequences.get(owner.index);
      if (sequence === undefined) {
        sequence = { kind: owner.kind, keys: [] };
        this.#sequences.set(owner.index, sequence);
      }
      sequence.keys.push(key);
    }
  };

  /** Writes the records to `path` as JSON. */
  async write(path: string): Promise<void> {
    await writeFile(
      path,
      JSON.stringify({
        keys: [...this.#keys].map(([key, record]) => ({
          key,
          workflows: [...record.workflows],
          kinds: [...record.kinds],
          sql: record.sql,
          tree: record.tree,
        })),
        sequences: Object.fromEntries(this.#sequences),
        samples: this.#samples.map(planSize),
      }),
    );
  }
}

/** An estimate of the bytes of an untyped plan by field of its statement. */
function planSize(plan: StatementPlan): Record<string, number> {
  if (!('statement' in plan)) {
    return {};
  }
  const sizes: Record<string, number> = {};
  const seen = new Set<object>();
  for (const [field, value] of Object.entries(plan.statement)) {
    sizes[field] = estimate(value, seen);
  }
  return sizes;
}

/**
 * The estimated heap bytes of `value` and what it holds, each object once:
 * 24 bytes per object plus 8 per property, 16 per array plus 8 per element,
 * 16 per string plus its length, and the bytes of a typed array's buffer.
 * The estimate is of a 64-bit heap without pointer compression.
 */
function estimate(value: unknown, seen: Set<object>): number {
  if (typeof value === 'string') {
    return 16 + value.length;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return 0;
  }
  seen.add(value);
  if (ArrayBuffer.isView(value)) {
    return 64 + value.byteLength;
  }
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + estimate(item, seen), 16 + 8 * value.length);
  }
  if (value instanceof Map) {
    let sum = 64 + 24 * value.size;
    for (const [key, item] of value) {
      sum += estimate(key, seen) + estimate(item, seen);
    }
    return sum;
  }
  const entries = Object.values(value);
  return entries.reduce<number>((sum, item) => sum + estimate(item, seen), 24 + 8 * entries.length);
}
