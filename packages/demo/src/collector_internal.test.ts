import { describe, expect, it } from 'vitest';
import { type K8sObject, readObject } from './manifests.ts';

type Service = K8sObject & {
  metadata: { annotations: Record<string, string> };
  spec: {
    type: string;
    loadBalancerSourceRanges: string[];
    ports: { port: number; targetPort: number }[];
    selector: Record<string, string>;
  };
};

type Deployment = K8sObject & {
  spec: { template: { metadata: { labels: Record<string, string> } } };
};

describe('collector-internal', () => {
  it('exposes the central collector inside the VPC to the noemata-ci pods only', async () => {
    const service = await readObject<Service>(
      'gke/platform/collector-internal.yaml',
      'Service',
      'collector-internal',
    );
    const collector = await readObject<Deployment>(
      'base/collector.yaml',
      'Deployment',
      'otel-collector',
    );

    expect({
      type: service.spec.type,
      annotations: service.metadata.annotations,
      sourceRanges: service.spec.loadBalancerSourceRanges,
      ports: service.spec.ports.map(({ port, targetPort }) => ({ port, targetPort })),
    }).toEqual({
      type: 'LoadBalancer',
      annotations: {
        'networking.gke.io/load-balancer-type': 'Internal',
        'networking.gke.io/load-balancer-ip-addresses': 'collector-internal',
      },
      sourceRanges: ['10.108.0.0/16'],
      ports: [{ port: 4318, targetPort: 4318 }],
    });
    expect(collector.spec.template.metadata.labels).toMatchObject(service.spec.selector);
  });
});
