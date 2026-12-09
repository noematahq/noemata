import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { isQueryNode, type QueryNode, type QuerySelectNode, q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { lowerNodeQuery } from '../../testing/node_query_sql.ts';
import type { NodeQueryStep } from '../../blocks/nodes/expressions/query/node_query.ts';
import type { SourcedEmit } from '../../effects/prepared_emit.ts';
import { alertMetricEmit, alertRecordEmit } from './alert_record_emit.ts';
import { detectionEmitsOver } from './detection_emit_projection.ts';
import { DetectionGroupIdentity } from './detection_record.ts';
import { ALERT_TRANSITION_COLUMNS } from './alert_columns.ts';

const TRANSITIONS = Table.fromDocuments([
  {
    service: 'checkout',
    value: 3,
    level: 'warning',
    kind: 'fired',
    [ALERT_TRANSITION_COLUMNS.eventId]: 'event-1',
    [ALERT_TRANSITION_COLUMNS.severity]: 'warn',
    [ALERT_TRANSITION_COLUMNS.body]: 'fired',
  },
]);

const INPUT = {
  kind: 'threshold',
  columns: TRANSITIONS.names,
  identity: new DetectionGroupIdentity(testInterning.cached, ['service']),
  observedRoute: null,
} as const;

/** The query of `emit` over the emit source. */
function queryOf(emit: SourcedEmit): NodeQueryStep {
  return emit;
}

/** The projection of a threshold transition record whose authored emit has `where`. */
function recordProjection(where: string | undefined): SourcedEmit {
  const record = alertRecordEmit(
    testInterning.cached,
    {
      emissionIndex: 0,
      persistent: true,
      emit: { log: { ...(where !== undefined && { where }) } },
      body: null,
      attributes: null,
      resourceAttributes: null,
    },
    INPUT,
    false,
  );
  return detectionEmitsOver(record.emits, TRANSITIONS).prepared[0]!;
}

/** The expression `prepared`'s statement projects for the attribute `attribute` of its first child. */
function projected(prepared: SourcedEmit, attribute: string): QueryNode {
  const [child] = prepared.children;
  const planned = (child === undefined ? undefined : 'log' in child ? child.log : child.metric)
    ?.attributes[attribute];
  if (planned === undefined || !('alias' in planned)) {
    throw new TypeError(`expected a projected attribute ${attribute}`);
  }
  const node = invocationRoot(
    lowerNodeQuery(queryOf(prepared), { timezone: 'UTC', roundTimerange: false }, testDialect).node,
  ) as QuerySelectNode;
  for (const item of node.body.items) {
    if (item.kind === 'aliased_select_item' && item.body.alias.body === planned.alias) {
      return item.body.item.body.expression;
    }
  }
  throw new TypeError(`expected an item aliased ${planned.alias}`);
}

/** The rendered `WHERE` predicate of `prepared`'s statement. */
function renderedWhere(prepared: SourcedEmit): string {
  const node = invocationRoot(
    lowerNodeQuery(queryOf(prepared), { timezone: 'UTC', roundTimerange: false }, testDialect).node,
  );
  const where = (node.body as { where?: unknown }).where;
  if (!isQueryNode(where)) {
    throw new TypeError('expected a WHERE predicate');
  }
  return testDialect.render(where as QueryNode).sql;
}

/** The predicate `text` rendered from its parsed form, as the planner reads composed text. */
function renderedText(text: string): string {
  return testDialect.render(testDialect.parseExpressionOrRaw(q.uncached, text)).sql;
}

describe('alertRecordEmit', () => {
  test('composes the transition row predicate with the authored where as nodes', () => {
    expect(renderedWhere(recordProjection(undefined))).toBe(renderedText('kind IS NOT NULL'));
    expect(renderedWhere(recordProjection("level = 'warning' OR value > 1"))).toBe(
      renderedText("(kind IS NOT NULL) AND (level = 'warning' OR value > 1)"),
    );
  });

  test('reads one group identity for the record and metric emits of an instance', () => {
    const metrics = alertMetricEmit(
      testInterning.cached,
      {
        emit: { metric_gauge: { name: 'noemata.alert.level', value: { identifier: 'value' } } },
        attributes: null,
        resourceAttributes: null,
        recommend: null,
        change: null,
        time: null,
      },
      INPUT,
      false,
    );
    const [metric] = detectionEmitsOver(metrics.emits, TRANSITIONS).prepared;
    const record = alertRecordEmit(
      testInterning.cached,
      {
        emissionIndex: 0,
        persistent: true,
        emit: { log: {} },
        body: null,
        attributes: null,
        resourceAttributes: null,
      },
      INPUT,
      false,
    );
    const [log] = detectionEmitsOver(record.emits, TRANSITIONS).prepared;
    expect({
      instance: projected(log!, 'noemata.detection.instance') === INPUT.identity.instance,
      shared:
        projected(metric!, 'noemata.detection.instance') ===
        projected(log!, 'noemata.detection.instance'),
    }).toEqual({ instance: true, shared: true });
  });
});
