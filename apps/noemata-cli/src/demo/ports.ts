import { findFreeUniformOffset } from '../services/process/port_shift.ts';

/** The host ports of the ClickHouse that runs in the demo cluster. */
export interface DemoClickHousePorts {
  readonly http: number;
  readonly native: number;
}

/** The host ports a demo cluster publishes. */
export interface DemoPorts {
  readonly shop: number;
  /** The in-cluster ClickHouse ports; `null` when the demo uses a remote ClickHouse. */
  readonly clickhouse: DemoClickHousePorts | null;
}

/**
 * Default host ports for a new demo. These avoid the ports used by projects
 * with managed ClickHouse.
 */
export const DEMO_BASE_PORTS = {
  shop: 18080,
  clickhouse: { http: 18123, native: 19000 },
} as const satisfies DemoPorts;

/**
 * NodePorts declared by `packages/demo/k8s/local` and `shop/values.local.yaml`.
 * k3d maps each NodePort to its corresponding host port.
 */
export const DEMO_NODE_PORTS = {
  shop: 30080,
  clickhouse: { http: 30123, native: 30900 },
} as const satisfies DemoPorts;

/** How many uniform shifts of {@link DEMO_BASE_PORTS} a new cluster tries. */
const MAX_PORT_SHIFT = 100;

/** The address k3d publishes the ports on. */
const DEMO_PORT_HOST = '127.0.0.1';

/**
 * Returns `preferred` when available; otherwise returns the first available
 * uniform shift of {@link DEMO_BASE_PORTS}, with ClickHouse ports only when
 * `inClusterClickHouse` is set. Returns `null` when no candidate among the
 * first {@link MAX_PORT_SHIFT} shifts is available.
 */
export async function findFreeDemoPorts(
  preferred: DemoPorts | null,
  inClusterClickHouse: boolean,
  reserved: ReadonlySet<number>,
  isFree: (port: number, host: string) => Promise<boolean>,
): Promise<DemoPorts | null> {
  const search = { first: 0, step: 1, blocked: reserved, isFree };
  if (
    preferred !== null &&
    (preferred.clickhouse !== null) === inClusterClickHouse &&
    (await findFreeUniformOffset(portList(preferred), { ...search, last: 0 })) !== null
  ) {
    return preferred;
  }
  const base: DemoPorts = inClusterClickHouse
    ? DEMO_BASE_PORTS
    : { shop: DEMO_BASE_PORTS.shop, clickhouse: null };
  const shift = await findFreeUniformOffset(portList(base), {
    ...search,
    last: MAX_PORT_SHIFT - 1,
  });
  if (shift === null) {
    return null;
  }
  return {
    shop: base.shop + shift,
    clickhouse:
      base.clickhouse === null
        ? null
        : { http: base.clickhouse.http + shift, native: base.clickhouse.native + shift },
  };
}

/** Returns every host port in `ports`. */
export function demoHostPorts(ports: DemoPorts): number[] {
  return ports.clickhouse === null
    ? [ports.shop]
    : [ports.shop, ports.clickhouse.http, ports.clickhouse.native];
}

function portList(ports: DemoPorts): { port: number; host: string }[] {
  return demoHostPorts(ports).map((port) => ({ port, host: DEMO_PORT_HOST }));
}
