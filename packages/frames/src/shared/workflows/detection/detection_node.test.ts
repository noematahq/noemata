import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { ResolvedDetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { thresholdDetectionNode } from './detection_node.ts';

/** A threshold detection over `from` grouped by `group_by`, alerting above `above`. */
function threshold(
  from: string,
  group_by: string | string[],
  above: number,
): ResolvedDetectionThreshold {
  return {
    emit: { log: {} },
    from,
    group_by,
    value: 'avg(Duration)',
    alert: { levels: { warning: { above } } },
  };
}

describe('thresholdDetectionNode', () => {
  test('shares the source and group-by nodes of detections built with one table', () => {
    const build = q.table().cached;
    const first = thresholdDetectionNode(build, threshold('traces', 'ServiceName', 1));
    const second = thresholdDetectionNode(build, threshold('traces', 'ServiceName', 2));
    const otherGroups = thresholdDetectionNode(
      build,
      threshold('traces', ['ServiceName', 'Pod'], 1),
    );
    const otherSource = thresholdDetectionNode(build, threshold('logs', 'ServiceName', 1));
    const { groupBy } = first.body;
    expect({
      source: second.body.source === first.body.source,
      groupBy: second.body.groupBy === groupBy,
      alert: second.body.groupBy.alert === groupBy.alert,
      identity: second.body.groupBy.identity === groupBy.identity,
      otherGroups: [
        otherGroups.body.groupBy === groupBy,
        otherGroups.body.groupBy.alert === groupBy.alert,
        otherGroups.body.source === first.body.source,
      ],
      otherSource: [
        otherSource.body.source === first.body.source,
        otherSource.body.groupBy === groupBy,
      ],
      clause: groupBy.clause === build.groupBy([...groupBy.elements]),
    }).toEqual({
      source: true,
      groupBy: true,
      alert: true,
      identity: true,
      otherGroups: [false, false, true],
      otherSource: [false, true],
      clause: true,
    });
  });

  test('builds new source and group-by nodes with uncached builders', () => {
    const first = thresholdDetectionNode(q.uncached, threshold('traces', 'ServiceName', 1));
    const second = thresholdDetectionNode(q.uncached, threshold('traces', 'ServiceName', 1));
    expect({
      source: second.body.source === first.body.source,
      groupBy: second.body.groupBy === first.body.groupBy,
      names: second.body.groupBy.names,
    }).toEqual({ source: false, groupBy: false, names: ['ServiceName'] });
  });
});
