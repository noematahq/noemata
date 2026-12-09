import { describe, expect, it } from 'vitest';
import { describeNamespaceProgress, summarizeNamespace } from './cluster_progress.ts';

const ready = { conditions: [{ type: 'Ready', status: 'True' }] };
const waiting = (reason: string) => ({ state: { waiting: { reason } } });

describe('summarizeNamespace', () => {
  it('counts ready and completed pods, open pulls, and pods that wait on an error', () => {
    expect(
      summarizeNamespace(
        {
          items: [
            { metadata: { name: 'clickhouse-0' }, status: { phase: 'Running', ...ready } },
            { metadata: { name: 'smoke-1' }, status: { phase: 'Succeeded' } },
            {
              metadata: { name: 'otel-collector-1' },
              status: {
                phase: 'Pending',
                initContainerStatuses: [waiting('PodInitializing')],
                containerStatuses: [waiting('ImagePullBackOff')],
              },
            },
            {
              metadata: { name: 'cart-1' },
              status: { phase: 'Pending', containerStatuses: [waiting('ContainerCreating')] },
            },
          ],
        },
        {
          items: [
            { reason: 'Pulling', message: 'Pulling image "clickhouse/clickhouse-server:26.10"' },
            {
              reason: 'Pulled',
              message: 'Successfully pulled image "clickhouse/clickhouse-server:26.10" in 30s',
            },
            {
              reason: 'Pulling',
              message: 'Pulling image "ghcr.io/open-telemetry/demo:3.0.0-cart"',
            },
            { reason: 'Pulling', message: 'Pulling image "busybox:latest"' },
            {
              reason: 'Pulled',
              message: 'Container image "busybox:latest" already present on machine',
            },
            { reason: 'Scheduled', message: 'Successfully assigned otel-demo/cart-1' },
          ],
        },
      ),
    ).toEqual({
      pods: 4,
      ready: 2,
      pulling: ['demo:3.0.0-cart'],
      problems: ['otel-collector-1: ImagePullBackOff'],
    });
  });
});

describe('describeNamespaceProgress', () => {
  it('names problems first, then up to two pulled images', () => {
    expect(
      [
        { pods: 3, ready: 1, pulling: ['a:1'], problems: ['cart-1: CrashLoopBackOff'] },
        { pods: 3, ready: 1, pulling: ['a:1', 'b:1', 'c:1', 'd:1'], problems: [] },
        { pods: 1, ready: 0, pulling: [], problems: [] },
      ].map(describeNamespaceProgress),
    ).toEqual([
      '1 of 3 pods ready; cart-1: CrashLoopBackOff',
      '1 of 3 pods ready; pulling a:1, b:1 and 2 more',
      '0 of 1 pod ready',
    ]);
  });
});
