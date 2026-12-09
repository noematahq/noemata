import { expect, it } from 'vitest';
import { readCollectorConfig } from './manifests.ts';

interface K8sAttributes {
  extract: unknown;
  pod_association: unknown[];
}

it('extracts the same identity on the node agent and the central collector', async () => {
  const [agent, central] = await Promise.all([
    readCollectorConfig('base/agent.yaml', 'otel-agent-config'),
    readCollectorConfig('base/collector.yaml', 'otel-collector-config'),
  ]);
  const agentAttributes = agent.processors['k8s_attributes'] as K8sAttributes;
  const centralAttributes = central.processors['k8s_attributes'] as K8sAttributes;

  expect(centralAttributes.extract).toEqual(agentAttributes.extract);
  expect(centralAttributes.pod_association).toEqual(agentAttributes.pod_association);
});
