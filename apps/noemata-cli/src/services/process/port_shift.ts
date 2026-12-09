import * as clack from '@clack/prompts';
import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import {
  getWorktreePortOffset,
  resolveServerPort,
  resolveServicePort,
} from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  DEFAULT_COLLECTOR_GRPC_PORT,
  DEFAULT_COLLECTOR_HTTP_PORT,
} from '@noemata/project-config/collect/collect_config.ts';
import {
  DEFAULT_CLICKHOUSE_HTTP_PORT,
  DEFAULT_CLICKHOUSE_KEEPER_PORT,
  DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT,
  DEFAULT_CLICKHOUSE_NATIVE_PORT,
  DEFAULT_CLICKHOUSE_PROMETHEUS_PORT,
} from '@noemata/project-config/db/db_clickhouse_config.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { runsEmbeddedKeeper } from '../../project/db/embedded_keeper.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { answerOrExit } from '../../util/answer_or_exit.ts';
import { resolveServerBinding, type ServerBinding } from '../noemata/server_binding.ts';
import { isDevLaunchAvailable } from '../noemata/start.ts';
import { getManagedServices, type ServiceKind } from '../service_kind.ts';
import {
  getServicePorts,
  isPortAvailable,
  preflightServicePorts,
  type PortRequirement,
} from './check_ports.ts';
import { portConflicts, reportImmovablePort, reportPortConflicts } from './port_conflicts.ts';

/** Step and ceiling for the free-port search: try +100, +200, … up to +1000. */
const OFFSET_STEP = 100;
const MAX_OFFSET = 1000;

/** One port a managed service intends to bind, and which service wants it. */
interface ManagedPort {
  service: ServiceKind;
  req: PortRequirement;
}

/** Every port this project's managed services intend to bind. */
function managedPortRequirements(project: Project, server: ServerBinding | null): ManagedPort[] {
  return getManagedServices(project).flatMap((service) =>
    getServicePorts(service, project, server).map((req) => ({ service, req })),
  );
}

/** A range of uniform offsets and the ports candidates must avoid. */
export interface UniformOffsetSearch {
  readonly first: number;
  readonly step: number;
  readonly last: number;
  readonly blocked: ReadonlySet<number>;
  readonly isFree: (port: number, host: string) => Promise<boolean>;
}

/**
 * The smallest offset in `first`, `first + step`, … up to `last` at which
 * every port is free, or `null` when the whole range is contended.
 *
 * Candidate ports in `blocked` are rejected before probing, even when the
 * availability check would report them as free.
 */
export async function findFreeUniformOffset(
  ports: readonly { port: number; host: string }[],
  search: UniformOffsetSearch,
): Promise<number | null> {
  for (let offset = search.first; offset <= search.last; offset += search.step) {
    if (ports.some(({ port }) => search.blocked.has(port + offset))) {
      continue;
    }
    const probes = await Promise.all(
      ports.map(({ port, host }) => search.isFree(port + offset, host)),
    );
    if (probes.every(Boolean)) {
      return offset;
    }
  }
  return null;
}

export interface ApplyPortOffsetOptions {
  /**
   * Whether `app.local.port` moves with the rest. `false` when the server's
   * port is fixed by a config layer above `server.yml` — writing a new port
   * here would then change nothing but the file.
   */
  shiftServerPort: boolean;
  /** The worktree port offset of the project, which `'auto'` ports add before the shift. */
  worktreePortOffset: number;
}

/**
 * Pin the local services' ports to `current + offset`, where `current` is the
 * port each service resolves to today (a literal it already carries, or the
 * `'auto'` base plus this worktree's offset) — the same value the probe
 * verified free at `+offset`.
 *
 * Only binary ClickHouse, a binary collector, and the local app carry managed
 * ports; external/docker variants are left untouched (external has no managed
 * port; docker isn't yet launchable).
 */
export function applyPortOffset(
  config: ProjectConfig,
  offset: number,
  { shiftServerPort, worktreePortOffset }: ApplyPortOffsetOptions,
): ProjectConfig {
  const next: ProjectConfig = { ...config };

  const ch = config.db ? fromExternalVariant(config.db.clickhouse) : undefined;
  if (ch?.type === 'binary') {
    next.db = {
      clickhouse: {
        binary: {
          ...ch.value,
          http_port:
            resolveServicePort(
              ch.value.http_port,
              DEFAULT_CLICKHOUSE_HTTP_PORT,
              worktreePortOffset,
            ) + offset,
          native_port:
            resolveServicePort(
              ch.value.native_port,
              DEFAULT_CLICKHOUSE_NATIVE_PORT,
              worktreePortOffset,
            ) + offset,
          prometheus_port:
            resolveServicePort(
              ch.value.prometheus_port,
              DEFAULT_CLICKHOUSE_PROMETHEUS_PORT,
              worktreePortOffset,
            ) + offset,
          // The preflight probes the Keeper ports only when ClickHouse runs Keeper,
          // so only then is the offset verified free for them.
          ...(runsEmbeddedKeeper(config)
            ? {
                keeper_port:
                  resolveServicePort(
                    ch.value.keeper_port,
                    DEFAULT_CLICKHOUSE_KEEPER_PORT,
                    worktreePortOffset,
                  ) + offset,
                keeper_raft_port:
                  resolveServicePort(
                    ch.value.keeper_raft_port,
                    DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT,
                    worktreePortOffset,
                  ) + offset,
              }
            : {}),
        },
      },
    };
  }

  const collector = config.collect?.collector
    ? fromExternalVariant(config.collect.collector)
    : undefined;
  if (collector?.type === 'binary' && config.collect) {
    next.collect = {
      ...config.collect,
      collector: {
        binary: {
          ...collector.value,
          http_port:
            resolveServicePort(
              collector.value.http_port,
              DEFAULT_COLLECTOR_HTTP_PORT,
              worktreePortOffset,
            ) + offset,
          grpc_port:
            resolveServicePort(
              collector.value.grpc_port,
              DEFAULT_COLLECTOR_GRPC_PORT,
              worktreePortOffset,
            ) + offset,
        },
      },
    };
  }

  const app = config.app ? fromExternalVariant(config.app) : undefined;
  if (app?.type === 'local' && shiftServerPort) {
    next.app = {
      local: { ...app.value, port: resolveServerPort(app.value.port, worktreePortOffset) + offset },
    };
  }

  return next;
}

/**
 * How {@link offerPortShift} treats an available shift: `yes` applies it
 * (`--shift-ports`), `ask` prompts first, and `no` reports the band and
 * applies nothing.
 */
export type PortShiftConsent = 'yes' | 'ask' | 'no';

export interface OfferPortShiftOptions {
  /**
   * Whether to apply the shift, prompt before applying it, or report the
   * available band without applying the shift.
   */
  consent: PortShiftConsent;
  /** Where the managed UI server will listen, or `null` when this project manages none. */
  server: ServerBinding | null;
  /**
   * The services this run will start (`--only` / `--except` already applied).
   * The shift itself still covers every managed service — it is written to
   * `noemata.json` and the stack keeps its port arithmetic — but a port that
   * can't move has to be free only for a service that is about to bind it.
   */
  services: ServiceKind[];
}

/**
 * What came of offering the shift:
 * - `shifted` — the config to persist.
 * - `declined` — nothing moved, because no free band exists, we couldn't
 *   prompt, or the user said no. The caller's usual remedies still apply.
 * - `immovable` — a port this project doesn't own is held by someone else, so
 *   no offset can help. Already reported in full, remedies included.
 */
export type PortShiftOutcome = { shifted: ProjectConfig } | { declined: {} } | { immovable: {} };

/**
 * Finds the next free uniform offset for this project's managed ports and
 * applies it, prompts before applying it, or reports it according to consent.
 * See {@link PortShiftOutcome} for the result.
 *
 * The offset applies to every shiftable managed port. Pinned ports remain
 * unchanged and must be free for services this run will start.
 */
export async function offerPortShift(
  project: Project,
  options: OfferPortShiftOptions,
): Promise<PortShiftOutcome> {
  const reqs = managedPortRequirements(project, options.server);
  const pinned = reqs.filter(({ req }) => !req.shiftable);
  const shiftable = reqs.filter(({ req }) => req.shiftable);
  if (shiftable.length === 0) {
    return { declined: {} };
  }

  // A port the project doesn't own stays where it is, so a service about to
  // bind it needs it free where it is — no offset can rescue it, and shifting
  // the rest onto a stack whose server can't start helps nobody. A pinned port
  // belonging to a service this run isn't starting is not that run's problem.
  const starting = pinned.filter(({ service }) => options.services.includes(service));
  const probes = await Promise.all(
    starting.map(async ({ req }) => ((await isPortAvailable(req.port, req.host)) ? null : req)),
  );
  const blocked = probes.find((req) => req !== null);
  if (blocked) {
    reportImmovablePort(blocked);
    return { immovable: {} };
  }

  // A pinned port reads as free while its service is not running, so a shift
  // must not land on one and write a collision into `noemata.json`.
  const offset = await findFreeUniformOffset(
    shiftable.map(({ req }) => req),
    {
      first: OFFSET_STEP,
      step: OFFSET_STEP,
      last: MAX_OFFSET,
      blocked: new Set(pinned.map(({ req }) => req.port)),
      isFree: isPortAvailable,
    },
  );
  if (offset === null) {
    clack.log.warn(
      `No port range up to +${MAX_OFFSET} has all of Noemata's ports free. ` +
        'Set explicit ports in noemata.json.',
    );
    return { declined: {} };
  }

  const shifted = shiftable
    .map(({ req }) => req.port + offset)
    .sort((a, b) => a - b)
    .join(', ');

  if (options.consent === 'no') {
    clack.log.info(
      `Shifting every Noemata service by +${offset} would work (${shifted}). ` +
        'Pass --shift-ports to apply it, or set the ports in noemata.json.',
    );
    return { declined: {} };
  }

  if (options.consent === 'yes') {
    clack.log.info(`Shifting Noemata's services by +${offset} to free ports (${shifted}).`);
  } else {
    const accept = answerOrExit(
      await clack.confirm({
        message: `Shift Noemata's services by +${offset} to free ports (${shifted})?`,
        initialValue: true,
      }),
    );
    if (!accept) {
      return { declined: {} };
    }
  }
  return {
    shifted: applyPortOffset(project.config, offset, {
      shiftServerPort: options.server?.portFromProject ?? true,
      worktreePortOffset: getWorktreePortOffset(project.worktreeName),
    }),
  };
}

/**
 * Checks this project's managed ports and offers to shift them according to
 * `consent` when another process holds a required port. Returns the shifted
 * config, or `null` when there is no conflict or no shift is applied.
 *
 * The setup wizard uses this helper for its unwritten config. `noemata compose
 * up` probes separately so it can persist the shifted config and check the new
 * ports before starting services.
 *
 * Resolves the server binding using the launch mode that flagless
 * `noemata compose up` would select.
 */
export async function offerPortShiftForConflicts(
  project: Project,
  paths: ProjectPaths,
  logger: Logger,
  consent: PortShiftConsent,
): Promise<ProjectConfig | null> {
  const server = await resolveServerBinding({
    project,
    paths,
    dev: isDevLaunchAvailable(),
    env: process.env,
    logger,
  });
  const services = getManagedServices(project);
  const states = await preflightServicePorts(services, project, paths, server);
  const conflicts = portConflicts(states);
  if (conflicts.length === 0) {
    return null;
  }
  reportPortConflicts(conflicts);
  const outcome = await offerPortShift(project, { consent, server, services });
  return 'shifted' in outcome ? outcome.shifted : null;
}

/** The `--shift-ports` option shared by commands that start Noemata services. */
export const SHIFT_PORTS_FLAG_OPTION = {
  'shift-ports': {
    type: 'boolean',
    default: false,
    description:
      'When another process holds a required port and no managed service is already running, shift managed ports to the next free +100 band and write them to noemata.json without asking. Without this flag, a terminal run asks first and a run without a terminal reports the band and stops.',
  },
} satisfies RunOptionsConfig;
