import { describe, expect, it } from 'vitest';
import { type K8sObject, readObject } from './manifests.ts';

interface PodSpec {
  shareProcessNamespace?: boolean;
  securityContext?: { runAsUser?: number };
  containers: { name: string; args?: string[] }[];
}

type Deployment = K8sObject & { spec: { template: { spec: PodSpec } } };

/** The API server closes a watch 30 to 60 minutes after it opens. */
const SHORTEST_WATCH_LIFETIME_SECONDS = 1800;

async function readReload(): Promise<{ spec: PodSpec; script: string }> {
  const { spec } = await readObject<Deployment>(
    'base/cluster-collector.yaml',
    'Deployment',
    'otel-k8s-cluster',
  );
  const script = spec.template.spec.containers.find((c) => c.name === 'reload')?.args?.[0] ?? '';
  return { spec: spec.template.spec, script };
}

describe('the events watch reload', () => {
  it('can signal the collector process', async () => {
    // A signal reaches another container only inside a shared PID namespace, and
    // only from the same user. Without either, `kill` fails and the watch stalls.
    const { spec, script } = await readReload();
    expect(spec.shareProcessNamespace).toBe(true);
    expect(spec.securityContext?.runAsUser).toBe(10001);
    expect(script).toMatch(/kill -HUP "\$\(pidof otelcol-k8s\)"/);
  });

  it('reloads before the API server closes the watch', async () => {
    const { script } = await readReload();
    const interval = Number(/sleep (\d+)/.exec(script)?.[1]);
    expect(interval).toBeGreaterThan(0);
    expect(interval).toBeLessThan(SHORTEST_WATCH_LIFETIME_SECONDS);
  });
});
