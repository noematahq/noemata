import { DEMO_PROFILES, type DemoProfileName } from '@noemata/demo/profiles.ts';
import { getBytesFormatter } from '@noemata/format/format_utils.ts';
import type { DemoPorts } from './ports.ts';

const formatBytes = getBytesFormatter({ base: 'binary' });

export interface DemoDeploySummaryInput {
  readonly clusterName: string;
  readonly profile: DemoProfileName;
  readonly ports: DemoPorts;
  readonly projectDir: string;
  /** The origin of a remote ClickHouse; `null` runs ClickHouse in the cluster. */
  readonly remoteClickHouse: string | null;
}

/** Returns the selected profile, services, ports, and estimated Docker memory for a new cluster. */
export function demoDeploySummary(input: DemoDeploySummaryInput): string {
  const profile = DEMO_PROFILES.find((p) => p.name === input.profile)!;
  const clickhouse = input.ports.clickhouse;
  return [
    `In Docker, the k3d cluster ${input.clusterName}:`,
    ...(clickhouse === null ? [] : ['  • ClickHouse, which stores the telemetry']),
    '  • OpenTelemetry collectors for the cluster, its node, and the shop',
    `  • The OpenTelemetry demo shop, ${input.profile} profile: ${profile.description}`,
    'On this machine:',
    `  • The Noemata server and UI, from ${input.projectDir}`,
    clickhouse === null
      ? "  • A collector that sends this machine's telemetry to the remote ClickHouse"
      : "  • A collector that sends this machine's telemetry to the cluster's ClickHouse",
    ...(input.remoteClickHouse === null
      ? []
      : [
          `ClickHouse at ${input.remoteClickHouse} stores the telemetry in the demo's own database.`,
        ]),
    clickhouse === null
      ? `Ports: the shop on localhost:${input.ports.shop}.`
      : `Ports: ClickHouse on localhost:${clickhouse.http} (HTTP) and localhost:${clickhouse.native} (native), the shop on localhost:${input.ports.shop}.`,
    `Estimated Docker memory for this profile: ${formatBytes(profile.required_docker_memory_bytes)}. The first start downloads several gigabytes of images.`,
  ].join('\n');
}
