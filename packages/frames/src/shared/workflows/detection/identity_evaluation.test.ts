import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedDetectionDisappears } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { nodeQuerySQL } from '../../testing/node_query_sql.ts';
import { alertLevelsNode } from './alert_levels_node.ts';
import { detectionNode } from './detection_node.ts';
import { AlertGroupsNode } from './alert_groups_node.ts';
import {
  predicateFlagsRun,
  seenHorizon,
  sightingsQuery,
  validateDisappearsGrace,
  validateIdentityGroupNames,
} from './identity_evaluation.ts';

const MINUTE = 60_000;

const APPEARS = {
  from: 'hostmetrics',
  where: "MetricName = 'system.cpu.time'",
  group_by: 'HostName',
};

describe('sightingsQuery', () => {
  test('one row per identity with the sighting span from the source time', () => {
    expect(
      nodeQuerySQL(
        sightingsQuery(
          testInterning.cached,
          detectionNode(testInterning.cached, { appears: APPEARS }),
          [],
          testDialect,
          false,
        ),
      ).sql,
    ).toMatchInlineSnapshot(
      `"SELECT HostName AS HostName, toDateTime64(min(_ts), 3) AS first_seen, toDateTime64(max(_ts), 3) AS last_seen, 1 AS \`noemata.internal.seen.present\` FROM hostmetrics WHERE MetricName = 'system.cpu.time' GROUP BY HostName"`,
    );
  });
});

describe('predicateFlagsRun', () => {
  test('binds one interned statement for equal levels and columns', () => {
    const run = () =>
      predicateFlagsRun(
        testInterning.cached,
        alertLevelsNode(testInterning.cached, {
          levels: { warning: { enter: 'misses >= 3', leave: 'misses = 0' } },
        }),
        testInterning.cached.object(AlertGroupsNode, { names: ['HostName'] }),
        ['HostName', 'misses'],
        false,
      );
    expect(run().arguments).toBe(run().arguments);
  });

  test('passes the rows through and lowers predicates with a NULL-safe default leave', () => {
    expect(
      nodeQuerySQL(
        predicateFlagsRun(
          testInterning.cached,
          alertLevelsNode(testInterning.cached, {
            levels: {
              warning: 'misses >= 3',
              critical: { enter: 'misses >= 10', leave: 'misses < 5' },
            },
          }),
          testInterning.cached.object(AlertGroupsNode, { names: ['HostName'] }),
          ['HostName', 'misses', 'last_seen_at'],
          false,
        ),
      ),
    ).toMatchInlineSnapshot(`
      {
        "sql": "SELECT HostName AS HostName, misses AS misses, last_seen_at AS last_seen_at, 1 AS \`noemata.internal.alert.present\`, misses >= 10 AS \`noemata.internal.alert.enter.critical\`, misses < 5 AS \`noemata.internal.alert.leave.critical\`, misses >= 3 AS \`noemata.internal.alert.enter.warning\`, NOT coalesce(misses >= 3, 0) AS \`noemata.internal.alert.leave.warning\`, 0 AS \`noemata.internal.alert.enter.info\`, 1 AS \`noemata.internal.alert.leave.info\`, CASE WHEN HostName IS NULL THEN '~null' WHEN toString(HostName) = '' THEN '~empty' ELSE replaceAll(replaceAll(toString(HostName), '~', '~~'), ',', '~,') END AS \`noemata.internal.alert.key\` FROM __inline_from",
        "tables": [],
      }
    `);
  });
});

describe('seenHorizon', () => {
  test('defaults to seven days and reads counts as occurrences', () => {
    expect(seenHorizon(undefined)).toEqual({ durationMs: 7 * 24 * 3_600_000 });
    expect(seenHorizon(4)).toEqual({ occurrences: 4 });
    expect(seenHorizon('30m')).toEqual({ durationMs: 30 * MINUTE });
  });
});

describe('validateDisappearsGrace', () => {
  const detection = (
    overrides: Partial<ResolvedDetectionDisappears>,
  ): ResolvedDetectionDisappears => ({
    emit: { log: {} },
    from: 'hostmetrics',
    group_by: 'HostName',
    alert: { levels: { warning: 'misses >= 1' } },
    ...overrides,
  });

  test('accepts the defaults and rejects a forget the grace outlives', () => {
    expect(() => validateDisappearsGrace(detection({}), MINUTE)).not.toThrow();
    // Grace of 5 occurrences, forgotten after 3 misses: can never fire.
    expect(() =>
      validateDisappearsGrace(
        detection({ forget: 3, alert: { for: 5, levels: { warning: 'misses >= 1' } } }),
        MINUTE,
      ),
    ).toThrow(DetectionConfigError);
  });

  test('compares mixed units on the occurrence grid', () => {
    // A 10m duration grace satisfies at miss 11 on a 1m grid; forget of 5
    // occurrences drops at miss 5.
    expect(() =>
      validateDisappearsGrace(
        detection({ forget: 5, alert: { for: '10m', levels: { warning: 'misses >= 1' } } }),
        MINUTE,
      ),
    ).toThrow(DetectionConfigError);
    expect(() =>
      validateDisappearsGrace(
        detection({ forget: '30m', alert: { for: 5, levels: { warning: 'misses >= 1' } } }),
        MINUTE,
      ),
    ).not.toThrow();
  });

  test('a detection without an alert has no grace to check', () => {
    expect(() => validateDisappearsGrace(detection({ alert: undefined }), MINUTE)).not.toThrow();
  });
});

describe('validateIdentityGroupNames', () => {
  test('rejects an empty group_by', () => {
    expect(() => validateIdentityGroupNames({ group_by: [] })).toThrow(DetectionConfigError);
  });

  test('rejects a dimension named after a generated column', () => {
    expect(() => validateIdentityGroupNames({ group_by: ['HostName', 'misses'] })).toThrow(
      DetectionConfigError,
    );
    expect(validateIdentityGroupNames({ group_by: 'HostName' })).toEqual(['HostName']);
  });
});
