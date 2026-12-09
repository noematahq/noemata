import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  collectSchemaOwner,
  resolveCollectSchema,
} from '@noemata/project-config/collect/collect_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { applyIntegrationEdits } from '../init/apply_integrations.ts';
import type { InstallOptions } from '../init/install_options.ts';
import { updateProject } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { writeProjectFiles } from '../project/write_project_files.ts';
import {
  assertDeploymentReady,
  reportDeploymentReadiness,
  type DeploymentInitializationReport,
} from '../project/deployment/report_initialization.ts';
import { ensureServerCertificateReported } from '../services/noemata/ensure_certificate.ts';
import { TLSToolingNotFoundError } from '../util/tls_errors.ts';
import { preflightServicePorts } from '../services/process/check_ports.ts';
import {
  portConflicts,
  reportPortConflictRemedies,
  reportPortConflicts,
} from '../services/process/port_conflicts.ts';
import { offerPortShift, type PortShiftOutcome } from '../services/process/port_shift.ts';
import { readyFile, waitForReadyFile, waitForReadyProbe } from '../services/process/readiness.ts';
import { runServicesAttached } from '../services/process/run_attached.ts';
import { resolveServerBinding } from '../services/noemata/server_binding.ts';
import { announceUI } from '../services/noemata/server_url.ts';
import { spawnSupervisor } from '../services/process/spawn_supervisor.ts';
import { buildServiceStart } from '../services/build_service_start.ts';
import { collectorTableWarnings, deploymentDependentService } from '../services/deployment_gate.ts';
import { loadProjectEnv, validateProjectEnv } from '../services/project_env.ts';
import { getManagedServices, logFile, type ServiceKind } from '../services/service_kind.ts';
import { applyServiceSelection, type ServiceSelection } from '../services/service_selection.ts';
import { isMissingEnvError, isServiceUnsupportedError } from '../services/service_start.ts';

const READINESS_TIMEOUT_MS = 60_000;

export interface RunServicesOptions {
  detach: boolean;
  /** Where attached child processes write their diagnostic output. */
  serviceOutput: 'terminal' | 'file';
  /**
   * Run the stack in development mode: serve the UI from source under the
   * file watcher (vs. the prebuilt production bundle).
   */
  dev: boolean;
  logger: Logger;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
  /**
   * `--yes`: initialize a deployment that is not ready without asking. Without
   * it, `up` asks in a terminal and stops otherwise.
   */
  yes: boolean;
  /**
   * Open the local UI in the browser once the `noemata` service is ready
   * (`--open`). The caller resolves the default (on for a human at a terminal,
   * off otherwise); a no-op when no local UI is managed.
   */
  open: boolean;
  /**
   * Apply a port shift without prompting when another process holds a required
   * port and no managed service is already running. When no managed service is
   * running and this is `false`, `up` prompts in a terminal or reports the
   * available band and stops.
   */
  shiftPorts: boolean;
  /**
   * The `--skills` and `--external-edits` overrides for reapplying integration
   * edits after a port shift, so that files such as `~/.claude/settings.json`
   * point at the shifted collector.
   */
  install: InstallOptions;
  /**
   * Restrict the run to a subset of the managed services (`--only` /
   * `--except`). Unset starts every managed service.
   */
  selection?: ServiceSelection;
}

/**
 * Regenerate config files, then start each enabled service in the order
 * ClickHouse, collector, server. Default mode runs respawn monitors in this
 * process; `--detach` forks a supervisor per service.
 *
 * The deployment is prepared before the server starts and, when the
 * deployment owns the collector's tables (`collect.schema`), before a stopped
 * collector starts. The command exits with code 1 if the deployment is not
 * ready. In `--detach` mode, services started earlier keep running; otherwise,
 * they stop when the command exits.
 */
export async function runServices(
  initialProject: Project,
  options: RunServicesOptions,
): Promise<void> {
  // Reassigned when the user accepts a port shift below, which rewrites
  // `noemata.json` — everything downstream must read the shifted config.
  let project = initialProject;
  const paths = getProjectPaths(project);
  const interactive = process.stdin.isTTY ?? false;

  await loadProjectEnv(paths);

  const managed = getManagedServices(project);
  if (managed.length === 0) {
    clack.log.warn('No managed services to start (all are configured as external).');
    return;
  }

  const services = applyServiceSelection(managed, options.selection);
  if (services.length === 0) {
    clack.log.warn(
      options.selection && 'include' in options.selection
        ? 'None of the services requested with --only are managed by this project.'
        : '--except excluded every managed service; nothing to start.',
    );
    return;
  }

  // Where the UI server will listen, as the server itself will resolve it:
  // `noemata.json` seeds it, but `server.overrides.yml`, the workspace config
  // and `NOEMATA_API_SERVER_*` all get a say. Everything that has to agree with
  // the running server — the port probe below, the URL we announce and open —
  // reads it from here rather than from `app.local.port`.
  let server = await resolveServerBinding({
    project,
    paths,
    dev: options.dev,
    env: process.env,
    logger: options.logger,
  });

  // Classify every service's ports before touching anything. A port held
  // by a process this project doesn't own aborts the whole run — we start
  // (and regenerate configs for) nothing — so we never half-start a stack
  // on top of a foreign listener. Services we already own are skipped
  // below; the rest start normally.
  let portStates = await preflightServicePorts(services, project, paths, server);
  const conflicts = portConflicts(portStates);
  if (conflicts.length > 0) {
    reportPortConflicts(conflicts);

    // The stack can move instead: offer to shift its shiftable managed ports
    // to the next free band and persist them, so the next `up` needs no prompt.
    //
    // Only while none of our services is running, though. A shift rewrites
    // every shiftable managed port, and an `already-running` service is
    // skipped rather than restarted — it would keep the port it started on
    // while every config we regenerate points at the new one, leaving e.g. a
    // fresh server addressing a ClickHouse port nothing listens on.
    const running = portStates.filter((state) => state.state === 'already-running');
    const outcome: PortShiftOutcome =
      running.length > 0
        ? { declined: {} }
        : await offerPortShift(project, {
            consent: options.shiftPorts ? 'yes' : interactive ? 'ask' : 'no',
            server,
            services,
          });
    if (!('shifted' in outcome)) {
      if (running.length > 0) {
        const names = running.map((state) => state.service).join(', ');
        clack.log.info(
          `Not offering to move Noemata's ports while ${names} ${running.length === 1 ? 'is' : 'are'} ` +
            'still running — they would keep the ports they started on. Run `noemata compose stop` first ' +
            'to shift the whole stack at once.',
        );
      }
      // An immovable port has already been reported with the only remedies that
      // reach it; repeating the generic ones would suggest `noemata config`,
      // which rewrites `noemata.json` and so cannot move that port.
      if (!('immovable' in outcome)) {
        reportPortConflictRemedies();
      }
      throw new GracefulExitError(1);
    }
    project = { ...project, config: outcome.shifted };
    await updateProject(project);
    clack.log.success(`Shifted ports written to ${paths.projectFile}.`);
    // Integration edits such as the Claude Code OTLP endpoint embed the
    // collector port.
    await applyIntegrationEdits(project, { only: null, ...options.install });

    // The shift moved `app.local.port`, so the server's config has to be
    // re-resolved before we probe again.
    server = await resolveServerBinding({
      project,
      paths,
      dev: options.dev,
      env: process.env,
      logger: options.logger,
    });
    portStates = await preflightServicePorts(services, project, paths, server);
    const remaining = portConflicts(portStates);
    if (remaining.length > 0) {
      // Something claimed one of the new ports between the probe and the write.
      reportPortConflicts(remaining);
      reportPortConflictRemedies();
      throw new GracefulExitError(1);
    }
  }
  const alreadyRunning = new Map(
    portStates.flatMap((s) => (s.state === 'already-running' ? [[s.service, s.pid] as const] : [])),
  );

  // Write the service configs from `noemata.json` before any service reads them.
  await writeProjectFiles(project);

  // The setup that `up` runs for an unconfigured project writes `.env` after
  // the initial load. Reload it before starting services; existing environment
  // values win.
  await loadProjectEnv(paths);
  try {
    validateProjectEnv(project);
  } catch (err) {
    if (isMissingEnvError(err)) {
      clack.log.error(err.message);
      throw new GracefulExitError(1);
    }
    throw err;
  }

  // Materialize the server's TLS certificate from the recorded `app.local.tls`
  // intent now that we're actually starting. A no-op for `none`/unset; for
  // `mkcert`/`self-signed` it generates the cert if missing and fails with a
  // clear error if the required tool isn't installed — e.g. a teammate runs
  // `noemata compose up` against a config that asks for mkcert without it on their PATH.
  // A freshly generated mkcert cert also gets its CA trusted (idempotent
  // `mkcert -install`), which covers running `up` against a config that asks for
  // mkcert without having gone through `noemata config` — a teammate's
  // checked-in config, or an agent that ran `--yes --tls mkcert`.
  try {
    ensureServerCertificateReported(paths, project.config, { interactive });
  } catch (err) {
    if (TLSToolingNotFoundError.is(err)) {
      clack.log.error(err.message);
      throw new GracefulExitError(1);
    }
    throw err;
  }

  // Check deployment readiness before the server starts and before a stopped
  // collector starts when the deployment owns its tables. If neither service
  // starts, check after the other services start. Initialize only with `--yes`
  // or after terminal confirmation.
  let preparation: Promise<DeploymentInitializationReport> | null = null;
  const prepareDeployment = (): Promise<DeploymentInitializationReport> =>
    (preparation ??= reportDeploymentReadiness(project, options.logger, {
      consent: options.yes ? 'yes' : interactive ? 'ask' : 'no',
    }));

  const schemaOwner = collectSchemaOwner(resolveCollectSchema(project.config.collect));
  for (const warning of collectorTableWarnings(project.config, services)) {
    clack.log.warn(warning);
  }

  if (!options.detach) {
    await runServicesAttached(project, {
      logger: options.logger,
      dev: options.dev,
      services,
      alreadyRunning,
      open: options.open,
      server,
      prepareDeployment,
      schemaOwner,
      serviceOutput: options.serviceOutput,
    });
    return;
  }

  // Whether the UI is up after this run — freshly started and ready, or already
  // running from a previous `up`. Drives the announce/open below.
  let noemataUp = alreadyRunning.has('noemata');
  const notReady: ServiceKind[] = [];

  for (const service of services) {
    const runningPid = alreadyRunning.get(service);
    const dependent = deploymentDependentService(service, {
      schemaOwner,
      alreadyRunning: runningPid !== undefined,
    });
    if (dependent !== null) {
      assertDeploymentReady(await prepareDeployment(), dependent, 'noemata compose up');
    }
    if (runningPid !== undefined) {
      clack.log.info(`${service} already running (pid ${runningPid}).`);
      continue;
    }

    // Build auto-installs any missing managed binary; doing it in the parent
    // keeps the download attached to the user's terminal before we fork the
    // detached supervisor.
    let start;
    try {
      start = await buildServiceStart(service, project, paths, { dev: options.dev });
    } catch (err) {
      if (isServiceUnsupportedError(err)) {
        clack.log.warn(`${service}: ${err.message}`);
        continue;
      }
      throw err;
    }

    const supervisorPid = spawnSupervisor(service, project.dir, options.dev);

    if (start.readiness) {
      const ready =
        'sentinel' in start.readiness
          ? await waitForReadyFile(readyFile(paths, service), READINESS_TIMEOUT_MS)
          : await waitForReadyProbe(start.readiness.probe, READINESS_TIMEOUT_MS);
      if (!ready) {
        clack.log.error(
          `${service}: did not report ready within ${READINESS_TIMEOUT_MS}ms. Check ${logFile(paths, service)}.`,
        );
        notReady.push(service);
        continue;
      }
    }

    if (service === 'noemata') {
      noemataUp = true;
    }

    clack.log.success(
      `Started ${service} supervisor (pid ${supervisorPid}); logs at ${logFile(paths, service)}`,
    );
  }

  await prepareDeployment();

  if (noemataUp) {
    await announceUI({ project, logger: options.logger, server, open: options.open });
  }

  // Services that miss the readiness deadline keep running under their
  // supervisors. Report failure so scripts do not treat the stack as ready.
  if (notReady.length > 0) {
    clack.log.error(
      `Not ready: ${notReady.join(', ')}. The supervisors are still running; ` +
        'run `noemata compose stop` to stop them.',
    );
    throw new GracefulExitError(1);
  }
}
