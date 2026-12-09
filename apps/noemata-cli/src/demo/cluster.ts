import fsp from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { DEMO_NODE_PORTS, type DemoPorts } from './ports.ts';
import { runTool } from './tool_output.ts';

/** Namespaces used by the platform and shop manifests. */
export const PLATFORM_NAMESPACE = 'otel-demo';
export const SHOP_NAMESPACE = 'otel-demo-v3';

export type ClusterState = 'absent' | 'running' | 'stopped';

interface K3dClusterRow {
  readonly name: string;
  readonly serversRunning: number;
}

/**
 * Converts a deployment name to a k3d cluster name by lowercasing it and
 * replacing underscores with hyphens.
 */
export function demoClusterName(deploymentName: string): string {
  return deploymentName.toLowerCase().replaceAll('_', '-');
}

/** Returns whether the cluster `name` is absent, running, or stopped. */
export async function clusterState(k3d: string, name: string): Promise<ClusterState> {
  const { stdout } = await execa(k3d, ['cluster', 'list', '-o', 'json']);
  const rows = JSON.parse(stdout) as K3dClusterRow[];
  const cluster = rows.find((row) => row.name === name);
  if (cluster === undefined) {
    return 'absent';
  }
  return cluster.serversRunning > 0 ? 'running' : 'stopped';
}

/**
 * Returns host ports published by k3d containers, including stopped clusters.
 */
export async function k3dPublishedPorts(): Promise<Set<number>> {
  const { stdout: ids } = await execa('docker', ['ps', '-aq', '--filter', 'label=app=k3d']);
  const containers = ids.split('\n').filter(Boolean);
  if (containers.length === 0) {
    return new Set();
  }
  // `docker inspect` can fail if k3d's tools container exits after `docker ps`.
  const { stdout } = await execa(
    'docker',
    ['inspect', '--format', '{{json .HostConfig.PortBindings}}', ...containers],
    { reject: false },
  );
  return parsePortBindings(stdout);
}

/** Returns host ports from the JSON port-binding output of `docker inspect`. */
export function parsePortBindings(output: string): Set<number> {
  const ports = new Set<number>();
  for (const line of output.split('\n')) {
    const bindings = JSON.parse(line.trim() || 'null') as Record<
      string,
      { HostPort?: string }[] | null
    > | null;
    for (const entries of Object.values(bindings ?? {})) {
      for (const { HostPort } of entries ?? []) {
        if (HostPort !== undefined && HostPort !== '') {
          ports.add(Number(HostPort));
        }
      }
    }
  }
  return ports;
}

/**
 * Creates a one-node cluster without a load balancer, Traefik, or ServiceLB.
 * Publishes the shop NodePort from the server container, and the ClickHouse
 * NodePorts when `ports.clickhouse` is set.
 */
export async function createCluster(
  k3d: string,
  name: string,
  ports: DemoPorts,
  logFile: string | null,
): Promise<void> {
  const published: [host: number, node: number][] = [[ports.shop, DEMO_NODE_PORTS.shop]];
  if (ports.clickhouse !== null) {
    published.push(
      [ports.clickhouse.http, DEMO_NODE_PORTS.clickhouse.http],
      [ports.clickhouse.native, DEMO_NODE_PORTS.clickhouse.native],
    );
  }
  const mappings = published.flatMap(([host, node]) => ['-p', `${host}:${node}@server:0:direct`]);
  await k3dRun(
    k3d,
    [
      'cluster',
      'create',
      name,
      '--servers',
      '1',
      '--no-lb',
      '--k3s-arg',
      '--disable=traefik@server:0',
      '--k3s-arg',
      '--disable=servicelb@server:0',
      '--kubeconfig-update-default=false',
      '--kubeconfig-switch-context=false',
      '--wait',
      '--timeout',
      '5m',
      ...mappings,
    ],
    'create the cluster',
    logFile,
  );
}

export async function startCluster(
  k3d: string,
  name: string,
  logFile: string | null,
): Promise<void> {
  await k3dRun(
    k3d,
    ['cluster', 'start', name, '--wait', '--timeout', '5m'],
    'start the cluster',
    logFile,
  );
}

export async function stopCluster(k3d: string, name: string): Promise<void> {
  await k3dRun(k3d, ['cluster', 'stop', name], 'stop the cluster', null);
}

export async function deleteCluster(k3d: string, name: string): Promise<void> {
  await k3dRun(k3d, ['cluster', 'delete', name], 'delete the cluster', null);
}

/** Runs k3d, appending its output to `logFile` or printing it when `logFile` is `null`. */
function k3dRun(k3d: string, args: string[], step: string, logFile: string | null): Promise<void> {
  return runTool({ binary: k3d, args, step: `k3d could not ${step}`, logFile });
}

/** Writes the kubeconfig of the cluster `name` to `file`. */
export async function writeKubeconfig(k3d: string, name: string, file: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await execa(k3d, ['kubeconfig', 'write', name, '--output', file, '--overwrite']);
}
