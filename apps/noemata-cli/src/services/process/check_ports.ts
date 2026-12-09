import net from 'node:net';
import { getWorktreePortOffset, resolveServicePort } from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  DEFAULT_CLICKHOUSE_HTTP_PORT,
  DEFAULT_CLICKHOUSE_KEEPER_PORT,
  DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT,
  DEFAULT_CLICKHOUSE_NATIVE_PORT,
  DEFAULT_CLICKHOUSE_PROMETHEUS_PORT,
} from '@noemata/project-config/db/db_clickhouse_config.ts';
import {
  DEFAULT_COLLECTOR_GRPC_PORT,
  DEFAULT_COLLECTOR_HTTP_PORT,
} from '@noemata/project-config/collect/collect_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runsEmbeddedKeeper } from '../../project/db/embedded_keeper.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import type { ServerBinding } from '../noemata/server_binding.ts';
import { pidFile, type ServiceKind } from '../service_kind.ts';
import { readStatus } from './pid_helpers.ts';

export interface PortRequirement {
  port: number;
  host: string;
  /** Human-readable label, e.g. "HTTP" or "gRPC". */
  label: string;
  /**
   * Whether moving this project's ports would move this one — true for every
   * port `noemata.json` owns. The UI server's port is the exception: it can be
   * fixed by a config layer above `server.yml` (see
   * {@link ServerBinding.portFromProject}), and then only its own source can
   * move it.
   */
  shiftable: boolean;
}

/**
 * Return the ports a managed service intends to bind. External-mode services
 * have no managed ports (they connect to an existing instance) and return `[]`.
 *
 * Everything but the UI server binds what `noemata.json` says, because the CLI
 * generates those services' configs wholesale. The UI server merges further
 * layers over what the CLI writes, so its binding is resolved separately and
 * passed in as {@link server} — `null` when this project manages no UI server.
 */
export function getServicePorts(
  kind: ServiceKind,
  project: Project,
  server: ServerBinding | null,
): PortRequirement[] {
  const portOffset = getWorktreePortOffset(project.worktreeName);
  switch (kind) {
    case 'clickhouse': {
      if (!project.config.db) {
        return [];
      }
      const variant = fromExternalVariant(project.config.db.clickhouse);
      if (variant.type === 'external') {
        return [];
      }
      return [
        {
          port: resolveServicePort(
            variant.value.http_port,
            DEFAULT_CLICKHOUSE_HTTP_PORT,
            portOffset,
          ),
          host: '127.0.0.1',
          label: 'HTTP',
          shiftable: true,
        },
        {
          port: resolveServicePort(
            variant.value.native_port,
            DEFAULT_CLICKHOUSE_NATIVE_PORT,
            portOffset,
          ),
          host: '127.0.0.1',
          label: 'native',
          shiftable: true,
        },
        {
          port: resolveServicePort(
            variant.value.prometheus_port,
            DEFAULT_CLICKHOUSE_PROMETHEUS_PORT,
            portOffset,
          ),
          host: '127.0.0.1',
          label: 'Prometheus',
          shiftable: true,
        },
        ...(runsEmbeddedKeeper(project.config)
          ? [
              {
                port: resolveServicePort(
                  variant.value.keeper_port,
                  DEFAULT_CLICKHOUSE_KEEPER_PORT,
                  portOffset,
                ),
                host: '127.0.0.1',
                label: 'Keeper',
                shiftable: true,
              },
              {
                port: resolveServicePort(
                  variant.value.keeper_raft_port,
                  DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT,
                  portOffset,
                ),
                host: '127.0.0.1',
                label: 'Keeper Raft',
                shiftable: true,
              },
            ]
          : []),
      ];
    }
    case 'collector': {
      const collector = project.config.collect?.collector;
      if (!collector) {
        return [];
      }
      const variant = fromExternalVariant(collector);
      if (variant.type === 'external') {
        return [];
      }
      return [
        {
          port: resolveServicePort(
            variant.value.http_port,
            DEFAULT_COLLECTOR_HTTP_PORT,
            portOffset,
          ),
          host: '127.0.0.1',
          label: 'OTLP HTTP',
          shiftable: true,
        },
        {
          port: resolveServicePort(
            variant.value.grpc_port,
            DEFAULT_COLLECTOR_GRPC_PORT,
            portOffset,
          ),
          host: '127.0.0.1',
          label: 'OTLP gRPC',
          shiftable: true,
        },
      ];
    }
    case 'noemata': {
      // Probe the address the server will pass to `listen` — both halves of it.
      // A port the server would never bind (because a config layer above
      // `server.yml` moved it) is not ours to block startup over, and a
      // hostname we guessed rather than read can pass here and still fail at
      // listen-time.
      if (server === null) {
        return [];
      }
      return [
        {
          port: server.port,
          host: server.hostname,
          label: 'HTTP',
          shiftable: server.portFromProject,
        },
      ];
    }
  }
}

/**
 * Probe whether `(host, port)` accepts a fresh `net.Server.listen`.
 * Resolves `true` when bind succeeds (and the test server is closed),
 * `false` when the kernel rejects it (EADDRINUSE, EACCES, …).
 *
 * `EADDRNOTAVAIL` is not a rejection: the address itself doesn't exist on this
 * machine, so nothing can be holding the port there either. IPv4-only hosts —
 * a container on an IPv4-only Kubernetes cluster, say — report it for every
 * `::1` bind, and treating that as a conflict blocks startup outright.
 */
export function isPortAvailable(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code === 'EADDRNOTAVAIL');
    });
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

/**
 * Outcome of classifying one managed service's ports before startup.
 *
 * - `already-running` — this project's own worker PID file points at a
 *   live process, so we own the port; re-running `up` is a no-op for it.
 * - `conflict` — one or more required ports are bound by a process this
 *   project doesn't own (a foreign process, or a stale/colliding Noemata
 *   one our PID files don't account for).
 * - `free` — every required port is bindable.
 */
export type ServicePortState =
  | { service: ServiceKind; state: 'free' }
  | { service: ServiceKind; state: 'already-running'; pid: number }
  | { service: ServiceKind; state: 'conflict'; conflicts: PortRequirement[] };

/**
 * Classify every managed service's ports before any service starts, so
 * the caller can decide as a whole: skip the ones already running, abort
 * the run if any port is held by a process we don't own, and start the
 * rest. Pure classification — it neither starts nor stops anything.
 *
 * Ownership is read from this project's worker PID files: a service whose
 * recorded PID is alive owns its ports and short-circuits the probe (it's
 * already running). Any other bound port is a {@link ServicePortState}
 * `conflict`. All services are probed concurrently.
 */
export async function preflightServicePorts(
  services: ServiceKind[],
  project: Project,
  paths: ProjectPaths,
  server: ServerBinding | null,
): Promise<ServicePortState[]> {
  return Promise.all(
    services.map(async (service): Promise<ServicePortState> => {
      const status = await readStatus(pidFile(paths, service));
      if (status.running && status.data) {
        return { service, state: 'already-running', pid: status.data.pid };
      }

      const ports = getServicePorts(service, project, server);
      const probes = await Promise.all(
        ports.map(async (req) => ({ req, available: await isPortAvailable(req.port, req.host) })),
      );
      const conflicts = probes.filter((p) => !p.available).map((p) => p.req);
      if (conflicts.length > 0) {
        return { service, state: 'conflict', conflicts };
      }
      return { service, state: 'free' };
    }),
  );
}
