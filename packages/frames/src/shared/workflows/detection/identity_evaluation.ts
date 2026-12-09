import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryBuilder,
  type QueryExpressionNode,
} from '@noemata/sql/query_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type {
  AlertLevelCondition,
  AlertPersistence,
  AlertStateDefinition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import {
  configuredAlertLevels,
  normalizeAlertTransition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  ResolvedDetectionAppears,
  ResolvedDetectionDisappears,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { detectionGroupNames } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import {
  boundStatementQuery,
  NODE_QUERY_SOURCE_RELATION,
  type BoundStatement,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { statementOf } from '../../db/instance_statement.ts';
import {
  DETECTION_KIND_COLUMN,
  DETECTION_LEVEL_COLUMN,
  validateGroupNames,
} from './detection_columns.ts';
import { persistenceGate } from './alert_config.ts';
import type { AlertPersistenceGate } from './alert_config.ts';
import type { DetectionNode } from './detection_node.ts';
import type { AlertLevelsNode } from './alert_levels_node.ts';
import type { AlertGroupsNode } from './alert_groups_node.ts';
import { detectionSourceStatementRun } from './detection_source_query.ts';

import { detectionColumnItem, detectionColumnItems } from './detection_column_items.ts';
import { CHANGES_COLUMNS } from './changes_evaluation.ts';
import { VALUE_CHANGE_COLUMNS } from './value_change_state.ts';
import { SEEN_INTERNAL_COLUMNS, SEEN_STATE_COLUMNS } from './seen_state.ts';

/**
 * The identity variants' output columns: an appearance row carries the
 * sighting span, a tracked disappears row carries the absence counters the
 * level predicates read.
 */
export const IDENTITY_COLUMNS = {
  firstSeen: 'first_seen',
  lastSeen: 'last_seen',
  misses: 'misses',
  lastSeenAt: 'last_seen_at',
} as const;

/** The default `remember`/`forget` horizon — carried state is always bounded. */
const DEFAULT_SEEN_HORIZON: AlertPersistence = '7d';

/** An authored horizon as a gate, defaulting to {@link DEFAULT_SEEN_HORIZON}. */
export function seenHorizon(value: AlertPersistence | undefined): AlertPersistenceGate {
  return persistenceGate(value ?? DEFAULT_SEEN_HORIZON);
}

/**
 * The alert block's `for` up-side as a gate, one occurrence when absent —
 * the appears consecutive-sightings debounce, and the disappears grace the
 * `forget` horizon is checked against.
 */
export function alertUpGate(
  alert: AlertStateDefinition<unknown> | undefined,
): AlertPersistenceGate {
  const persistence = alert?.for;
  const up = typeof persistence === 'object' && persistence !== null ? persistence.up : persistence;
  return persistenceGate(up);
}

/**
 * The sightings evaluation as one authored-dialect query: one row per
 * identity sighted in the active window, with the sighting span from the
 * source's `_ts`, which the source must expose (a view table declares it; a
 * sub-query source needs a `_ts` column of its own). The select also carries
 * a constant presence marker, which the seen set's advance join reads
 * (`seen_query.ts`). Built when the instance node is constructed, with the
 * statement bound once by `build`; a kept instance node (`kept`) binds an
 * `InstanceStatement`.
 */
export function sightingsQuery(
  build: QueryBuilder,
  node: DetectionNode,
  projections: readonly QueryAliasedSelectItemNode[],
  dialect: QueryDialect,
  kept: boolean,
): NodeQueryRun<BoundStatement> {
  const { where, groupBy } = node;
  return detectionSourceStatementRun(
    build,
    {
      relation: node.source.relation(dialect, build),
      ...(where !== null && { where }),
      items: groupBy.items.concat(...projections, ...SIGHTING_ITEMS),
      group_by: groupBy.clause,
    },
    'query',
    kept,
  ).run;
}

/**
 * Returns the sighting span from the source's `_ts` and a presence marker.
 * The span uses millisecond `DateTime64` values because ClickHouse returns a
 * `DateTime` to Arrow as `UInt32` epoch seconds.
 */
const SIGHTING_ITEMS: readonly QueryAliasedSelectItemNode[] = [
  q.cached.aliasedSelectItem(
    q.cached.selectItem(seenTime(q.cached, q.cached.syntax.expression('min(_ts)'))),
    q.cached.unqualifiedIdentifier(IDENTITY_COLUMNS.firstSeen),
  ),
  q.cached.aliasedSelectItem(
    q.cached.selectItem(seenTime(q.cached, q.cached.syntax.expression('max(_ts)'))),
    q.cached.unqualifiedIdentifier(IDENTITY_COLUMNS.lastSeen),
  ),
  q.cached.aliasedSelectItem(
    q.cached.selectItem(q.cached.number('1')),
    q.cached.unqualifiedIdentifier(SEEN_INTERNAL_COLUMNS.present),
  ),
];

/**
 * Converts a time to the seen set's millisecond `DateTime64` type. NULL stays
 * NULL, and integer input is interpreted as epoch seconds.
 */
export function seenTime(build: QueryBuilder, time: QueryExpressionNode): QueryExpressionNode {
  return build.call('toDateTime64', [time, build.number('3')]);
}

/** The columns of the in-memory rows, then the flag columns and the key column. */
const PREDICATE_FLAGS = queryTemplate(
  'statement',
  { items: { list: 'select_item' }, context: 'context' },
  ({ items, context }, tq) => tq.select({ items, from: NODE_QUERY_SOURCE_RELATION, context }),
);

/** The predicate flags query, which every detection shares; a run passes its bound statement. */
const PREDICATE_FLAGS_QUERY = boundStatementQuery();

/**
 * The level predicates lowered to the machine's 0/1 flag columns, then the
 * key column of the machine's `groups` (`AlertGroupsNode.keyItem`), as a
 * pipeline step over the variant's in-memory rows (`columns`): the
 * evaluation the alert machine reads. The predicates read module-computed
 * columns (`misses`, `first_seen`), which no source statement has. The
 * default leave is the NULL-safe negation of the enter predicate, exactly as
 * the threshold lowers comparators; an authored leave keeps its own SQL
 * semantics. The statement is equal for every run, so it is bound once with
 * `build`, the builders of the instance node; a kept instance node (`kept`)
 * binds an `InstanceStatement`.
 */
export function predicateFlagsRun(
  build: QueryBuilder,
  levels: AlertLevelsNode,
  groups: AlertGroupsNode,
  columns: readonly string[],
  kept: boolean,
): NodeQueryRun<BoundStatement> {
  const statement = build.bind(PREDICATE_FLAGS, {
    items: build.nodeList([
      ...columns.map((name) => flaggedColumnItem(build, name)),
      ...levels.flagItems,
      groups.keyItem,
    ]),
    context: PREDICATE_FLAGS_QUERY.renderContexts[0],
  });
  return { query: PREDICATE_FLAGS_QUERY, arguments: statementOf(statement, kept) };
}

/** `name AS name` of each output column of the variants that flag their rows, which every flags query shares. */
const OUTPUT_COLUMN_NAMES = [
  ...Object.values(IDENTITY_COLUMNS),
  ...Object.values(CHANGES_COLUMNS),
  ...Object.values(VALUE_CHANGE_COLUMNS),
];
const OUTPUT_COLUMN_ITEMS: ReadonlyMap<string, QueryAliasedSelectItemNode> = new Map(
  detectionColumnItems(q.cached, OUTPUT_COLUMN_NAMES).map((item, index) => [
    OUTPUT_COLUMN_NAMES[index]!,
    item,
  ]),
);

/** `name AS name`: the shared item of an output or fixed column, or a new item of any other column. */
function flaggedColumnItem(build: QueryBuilder, name: string): QueryAliasedSelectItemNode {
  return OUTPUT_COLUMN_ITEMS.get(name) ?? detectionColumnItem(build, name);
}

/** Each configured level's enter predicate in record vocabulary (`alert.condition`). */
export function predicateConditions(
  definition: AlertStateDefinition<string>,
): Partial<Record<AlertLevel, AlertLevelCondition>> {
  return Object.fromEntries(
    configuredAlertLevels(definition).map((level) => [
      level,
      { predicate: normalizeAlertTransition(definition.levels[level]!).enter },
    ]),
  );
}

/**
 * `forget` must outlast the alert's `for.up` on the occurrence grid, or a
 * missing identity is dropped from the seen set before the grace ever
 * satisfies and the detection can never fire. Both sides reduce to the miss
 * count they trigger at; mixed units go through the schedule interval, which
 * is why this runs at compile against the pinned scheduling interval rather than in
 * the schema.
 */
export function validateDisappearsGrace(
  detection: ResolvedDetectionDisappears,
  intervalMs: number,
): void {
  if (detection.alert === undefined) {
    return;
  }
  const grace = alertUpGate(detection.alert);
  const horizon = seenHorizon(detection.forget);
  // The up gate accrues elapsed time from the first missing occurrence, so a
  // duration grace satisfies one interval later than the same duration
  // horizon expires.
  const fireMiss =
    'occurrences' in grace ? grace.occurrences : Math.ceil(grace.durationMs / intervalMs) + 1;
  const dropMiss =
    'occurrences' in horizon ? horizon.occurrences : Math.ceil(horizon.durationMs / intervalMs);
  if (fireMiss >= dropMiss) {
    throw new DetectionConfigError(
      `disappears.forget must outlast alert.for.up on the occurrence grid: the identity would be forgotten at miss ${dropMiss}, before the grace satisfies at miss ${fireMiss}.`,
    );
  }
}

/**
 * Group dimensions must not collide with the columns the variant computes
 * beside them — the module's output columns, the persisted state columns,
 * and the machine's appended verdicts.
 */
export function validateIdentityGroupNames(definition: {
  group_by: ResolvedDetectionAppears['group_by'];
}): string[] {
  const names = detectionGroupNames(definition);
  if (names.length === 0) {
    throw new DetectionConfigError(
      'an identity detection needs at least one group_by dimension; the dimensions are the identity being watched.',
    );
  }
  validateGroupNames(
    names,
    {
      columns: [
        ...Object.values(IDENTITY_COLUMNS),
        ...Object.values(SEEN_STATE_COLUMNS),
        ...Object.values(SEEN_INTERNAL_COLUMNS),
        DETECTION_LEVEL_COLUMN,
        DETECTION_KIND_COLUMN,
      ],
    },
    "an identity detection's",
  );
  return names;
}
