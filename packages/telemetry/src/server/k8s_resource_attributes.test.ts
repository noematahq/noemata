import { describe, expect, it } from 'vitest';
import { readK8sResourceAttributes } from './k8s_resource_attributes.ts';

describe('readK8sResourceAttributes', () => {
  it('maps the downward-API variables to k8s resource attributes', () => {
    expect(
      readK8sResourceAttributes({
        K8S_POD_NAME: 'noemata-workflow-runner-6d774576d5-c4xn6',
        K8S_NAMESPACE_NAME: 'otel-demo',
        K8S_NODE_NAME: 'gke-noemata-otel-demo-default-pool-77025ee0-ttiq',
        HOSTNAME: 'noemata-workflow-runner-6d774576d5-c4xn6',
      }),
    ).toEqual({
      'k8s.pod.name': 'noemata-workflow-runner-6d774576d5-c4xn6',
      'k8s.namespace.name': 'otel-demo',
      'k8s.node.name': 'gke-noemata-otel-demo-default-pool-77025ee0-ttiq',
    });
  });

  it('skips unset and empty variables', () => {
    expect(readK8sResourceAttributes({ K8S_POD_NAME: 'pod', K8S_NODE_NAME: '' })).toEqual({
      'k8s.pod.name': 'pod',
    });
    expect(readK8sResourceAttributes({})).toEqual({});
  });
});
