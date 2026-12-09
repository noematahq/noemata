import { describe, expect, it } from 'vitest';
import { type K8sObject, readObject } from './manifests.ts';

interface PodSpec {
  nodeSelector?: Record<string, string>;
  affinity?: {
    nodeAffinity?: {
      requiredDuringSchedulingIgnoredDuringExecution?: unknown;
      preferredDuringSchedulingIgnoredDuringExecution?: unknown;
    };
  };
  tolerations?: unknown;
}

type StatefulSet = K8sObject & { spec: { template: { spec: PodSpec } } };

describe('ClickHouse scheduling', () => {
  it('runs on any node in the base', async () => {
    const { spec } = await readObject<StatefulSet>(
      'base/clickhouse.yaml',
      'StatefulSet',
      'clickhouse',
    );
    expect(spec.template.spec.nodeSelector).toBeUndefined();
    expect(spec.template.spec.affinity).toBeUndefined();
    expect(spec.template.spec.tolerations).toBeUndefined();
  });

  it('prefers the GKE clickhouse node pool without requiring it', async () => {
    // Preferred affinity lets ClickHouse run on a shared node when the
    // `clickhouse` pool and its label are absent. A hard constraint would leave
    // ClickHouse Pending in that case.
    const { spec } = await readObject<StatefulSet>(
      'gke/platform/patches/clickhouse-scheduling.yaml',
      'StatefulSet',
      'clickhouse',
    );
    const nodeAffinity = spec.template.spec.affinity?.nodeAffinity;
    expect(spec.template.spec.nodeSelector).toBeUndefined();
    expect(nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution).toBeUndefined();
    expect(nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution).toEqual([
      {
        weight: 100,
        preference: {
          matchExpressions: [
            { key: 'noemata.io/workload', operator: 'In', values: ['clickhouse'] },
          ],
        },
      },
    ]);
    expect(spec.template.spec.tolerations).toEqual([
      { key: 'noemata.io/workload', operator: 'Equal', value: 'clickhouse', effect: 'NoSchedule' },
    ]);
  });
});
