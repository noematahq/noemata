import { GROUPING_SET_SOURCE } from '@noemata/frames/shared/blocks/nodes/expressions/grouping_set/grouping_set_query.ts';
import { INLINE_BINDING_PREFIX } from '@noemata/frames/shared/blocks/nodes/expressions/query/resolve_query_expressions.ts';
import { PreparedStatement } from '@noemata/frames/shared/db/prepared_statement.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  markAlertRecordProps,
  type AlertRecordProps,
} from '@noemata/frames/shared/workflows/detection/alert_record_emit.ts';
import { ALERT_RECORD_TYPE } from '@noemata/frames/shared/workflows/detection/alert_stages.ts';
import { AlertTransitionStatements } from '@noemata/frames/shared/workflows/detection/alert_transition_query.ts';
import { markDetectionEmits } from '@noemata/frames/shared/workflows/detection/detection_emit_projection.ts';
import { DetectionInstanceNode } from '@noemata/frames/shared/workflows/detection/detection_instance_node.ts';
import { InternedMark, type InternedHolder } from '@noemata/sql/interned_mark.ts';
import type { KeptStatement } from '@noemata/sql/kept_statement.ts';
import type { QueryNodeBase } from '@noemata/sql/query_node_base.ts';

/**
 * The role of a prepared statement in its detection instance:
 *
 * - `clickhouse`: a statement that reads a database table, which runs on
 *   ClickHouse, such as a threshold's evaluation.
 * - `transition`: an alert machine's transition (`AlertTransitionStatements`).
 * - `record_emit`: an emit of the `@expr/alert_record` stage: transition log
 *   records and alert metrics.
 * - `settled_emit`: an emit over the settled rows (`DetectionInstanceNode.emits`).
 * - `other`: every other in-memory statement, such as an alert machine's
 *   state and output projections.
 */
export const STATEMENT_FAMILIES = [
  'clickhouse',
  'transition',
  'record_emit',
  'settled_emit',
  'other',
] as const;

export type StatementFamily = (typeof STATEMENT_FAMILIES)[number];

/** The prepared and kept statements that the live owners of a store reach, by family. */
export interface StatementFamilyCounts {
  /** Prepared statements of each family. */
  prepared: Record<StatementFamily, number>;
  /** Distinct kept statements (`KeptStatement`) of the prepared statements of each family. */
  kept: Record<StatementFamily, number>;
  /** Distinct kept statements of all families; a kept statement in two families counts once. */
  keptTotal: number;
}

/**
 * Whether a node query run passes `table` inline: an inline binding of a
 * `from:` slot, such as `__inline_from` or `__inline_left_join_from`, or the
 * grouping set source. A statement that reads another table runs on the
 * database.
 */
function isInlineTable(table: string): boolean {
  return table.startsWith(INLINE_BINDING_PREFIX) || table === GROUPING_SET_SOURCE;
}

/** A mark that collects the prepared statements it reaches and does not enter them. */
class PreparedStatementMark extends InternedMark {
  readonly reached = new Set<PreparedStatement>();

  override holder(holder: InternedHolder): void {
    if (holder instanceof PreparedStatement) {
      this.reached.add(holder);
    } else {
      super.holder(holder);
    }
  }
}

/**
 * A mark of the live owners of a store that collects the detection
 * instances, and the prepared statements that the transition statements of
 * an alert machine hold.
 */
class OwnerMark extends PreparedStatementMark {
  readonly instances = new Set<DetectionInstanceNode>();
  readonly transitions = new Set<PreparedStatement>();
  /** The transition statements that the mark is inside. */
  #transitions = 0;

  override node(node: QueryNodeBase<string, unknown>): void {
    if (DetectionInstanceNode.is(node)) {
      this.instances.add(node);
    }
    super.node(node);
  }

  override holder(holder: InternedHolder): void {
    if (holder instanceof PreparedStatement && this.#transitions > 0) {
      this.transitions.add(holder);
    }
    const transition = holder instanceof AlertTransitionStatements ? 1 : 0;
    this.#transitions += transition;
    try {
      super.holder(holder);
    } finally {
      this.#transitions -= transition;
    }
  }
}

/**
 * The props of each `@expr/alert_record` stage in the stage expression
 * `stage`: a pipeline of plain objects and arrays, keyed by expression type.
 */
function alertRecordProps(stage: unknown, found: AlertRecordProps[]): void {
  if (Array.isArray(stage)) {
    for (const element of stage) {
      alertRecordProps(element, found);
    }
    return;
  }
  if (typeof stage !== 'object' || stage === null) {
    return;
  }
  const prototype: unknown = Object.getPrototypeOf(stage);
  if (prototype !== Object.prototype && prototype !== null) {
    return;
  }
  for (const [type, props] of Object.entries(stage)) {
    if (type === ALERT_RECORD_TYPE) {
      found.push(props as AlertRecordProps);
    } else {
      alertRecordProps(props, found);
    }
  }
}

/** Whether the statement of `prepared` reads a table that no node query run passes inline. */
function readsDatabase(prepared: PreparedStatement): boolean {
  for (const table of prepared.kept.tables) {
    if (!isInlineTable(table)) {
      return true;
    }
  }
  return false;
}

/**
 * Counts the prepared statements that the live owners of `store` reach
 * (`FrameStore.markLiveOwners`) and their kept statements, by family. The
 * roles come from the objects that hold each statement: the transition
 * statements of an alert machine, the settled emits of a detection
 * instance, and the props of its alert record stage. A statement in none of
 * these is a ClickHouse statement when it reads a database table. The marks
 * delete nothing; each one stamps the nodes it visits, as a release's mark
 * does.
 */
export function statementFamilies(store: FrameStore): StatementFamilyCounts {
  const owners = new OwnerMark(store.interning);
  store.markLiveOwners(owners);
  const settled = new PreparedStatementMark(store.interning);
  const records = new PreparedStatementMark(store.interning);
  for (const instance of owners.instances) {
    if (instance.emits !== null) {
      markDetectionEmits(instance.emits, settled);
    }
    const found: AlertRecordProps[] = [];
    alertRecordProps(instance.stages(null), found);
    for (const props of found) {
      markAlertRecordProps(props, records);
    }
  }
  const empty = () =>
    Object.fromEntries(STATEMENT_FAMILIES.map((family) => [family, 0])) as Record<
      StatementFamily,
      number
    >;
  const prepared = empty();
  const keptByFamily = new Map<StatementFamily, Set<KeptStatement>>(
    STATEMENT_FAMILIES.map((family) => [family, new Set()]),
  );
  const keptTotal = new Set<KeptStatement>();
  for (const statement of owners.reached) {
    const family: StatementFamily = owners.transitions.has(statement)
      ? 'transition'
      : settled.reached.has(statement)
        ? 'settled_emit'
        : records.reached.has(statement)
          ? 'record_emit'
          : readsDatabase(statement)
            ? 'clickhouse'
            : 'other';
    prepared[family]++;
    keptByFamily.get(family)!.add(statement.kept);
    keptTotal.add(statement.kept);
  }
  const kept = empty();
  for (const [family, statements] of keptByFamily) {
    kept[family] = statements.size;
  }
  return { prepared, kept, keptTotal: keptTotal.size };
}
