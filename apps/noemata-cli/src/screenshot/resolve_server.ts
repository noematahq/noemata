import { setTimeout as delay } from 'node:timers/promises';
import { execa, type ResultPromise } from 'execa';
import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import { isAbortError } from '@noemata/std/abort.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../project/project_paths.ts';
import {
  assertDeploymentReady,
  reportDeploymentReadiness,
} from '../project/deployment/report_initialization.ts';
import { ensureServerCertificateReported } from '../services/noemata/ensure_certificate.ts';
import { buildNoemataStart } from '../services/noemata/start.ts';
import { getLocalServerUrl } from '../services/noemata/server_url.ts';
import { resolveServerBinding } from '../services/noemata/server_binding.ts';
import { stopByGroup } from '../services/process/pid_helpers.ts';
import { ServiceUnsupportedError } from '../services/service_start.ts';
import { insecureFetch } from './insecure_fetch.ts';
import { ServerStartFailedError } from './screenshot_errors.ts';

/** How long a server we started ourselves gets to begin answering. */
const START_TIMEOUT_MS = 60_000;
const PROBE_INTERVAL_MS = 200;

export interface ResolvedServer {
  /** Origin the render route is reached on, e.g. `https://localhost:3228`. */
  url: string;
  /** Stop a server this process started; a no-op for one it reused. */
  stop: () => Promise<void>;
}

/**
 * Point the capture at a server, reusing one that is already up.
 *
 * Reuse is decided by probing the port rather than by the PID files: `pnpm dev`
 * and an externally-supervised server both serve without claiming them, and a
 * screenshot only needs something answering on the binding this project
 * resolves.
 */
export async function resolveServer({
  project,
  paths,
  dev,
  logger,
  signal,
}: {
  project: Project;
  paths: ProjectPaths;
  dev: boolean;
  logger: Logger;
  signal: AbortSignal;
}): Promise<ResolvedServer> {
  const binding = await resolveServerBinding({ project, paths, dev, env: process.env, logger });
  if (binding === null) {
    throw new ServiceUnsupportedError(
      'This project has no Noemata UI for the CLI to screenshot. Configure `app.local` in noemata.json, ' +
        'or point --project at a project that has one.',
    );
  }

  const url = getLocalServerUrl(binding);
  if (await isAnswering(url, signal)) {
    return { url, stop: async () => {} };
  }

  // The `--dev` watcher can outlive a server that exits during startup.
  // Check readiness first so an unready deployment does not wait for the timeout.
  assertDeploymentReady(
    await reportDeploymentReadiness(project, logger, { consent: 'no' }),
    'noemata',
    'noemata screenshot',
  );

  return startServer({ url, project, paths, dev, signal });
}

/**
 * Start the project server in the resolved launch mode and wait for it to answer.
 *
 * A child rather than {@link serveInProcess} because this process also runs a
 * browser and holds the capture: hosting the server here would keep the whole
 * server graph resident behind Chrome, and the screenshot's own exit would have
 * to unwind the server's shutdown. Killing a child is the whole teardown.
 */
async function startServer({
  url,
  project,
  paths,
  dev,
  signal,
}: {
  url: string;
  project: Project;
  paths: ProjectPaths;
  dev: boolean;
  signal: AbortSignal;
}): Promise<ResolvedServer> {
  // Spawned with `stdio: 'ignore'` below, so nothing reads these logs.
  const start = buildNoemataStart(project, paths, { dev, logs: 'discarded' });
  ensureServerCertificateReported(paths, project.config, { interactive: false });
  const spinner = clack.spinner();
  spinner.start('Starting the Noemata server…');

  const [command, ...args] = start.command;
  const child: ResultPromise = execa(command, args, {
    cwd: start.cwd,
    env: { ...process.env, ...start.env },
    stdio: 'ignore',
    // Detached so a Ctrl-C in this terminal reaches the CLI rather than being
    // delivered to the server first and orphaning the capture mid-shot.
    detached: true,
    reject: false,
  });

  const stop = async (): Promise<void> => {
    if (child.pid !== undefined) {
      await stopByGroup(child.pid);
    }
    await child.catch(() => {});
  };

  try {
    await waitForServer(url, child, dev, signal);
  } catch (error) {
    spinner.stop('The Noemata server did not start.');
    await stop();
    throw error;
  }
  spinner.stop(`Noemata server started at ${url}.`);
  return { url, stop };
}

/** Poll until the server answers, it exits, or the budget runs out. */
async function waitForServer(
  url: string,
  child: ResultPromise,
  dev: boolean,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  // `reject: false`, so the child settles rather than rejecting on a non-zero
  // exit — one handler covers every way it can end.
  let exited = false;
  void child.then(() => {
    exited = true;
  });

  for (;;) {
    if (await isAnswering(url, signal)) {
      return;
    }
    if (exited) {
      throw new ServerStartFailedError(
        `The Noemata server exited during start-up. Run \`noemata compose up --${dev ? 'dev' : 'prod'} ` +
          '--only server` to see why.',
      );
    }
    if (Date.now() >= deadline) {
      throw new ServerStartFailedError(
        `The Noemata server did not answer at ${url} within ${START_TIMEOUT_MS}ms. ` +
          `Run \`noemata compose up --${dev ? 'dev' : 'prod'} --only server\` to see its output.`,
      );
    }
    await delay(PROBE_INTERVAL_MS, undefined, { signal });
  }
}

/**
 * Whether something is serving Noemata at `url`.
 *
 * Any HTTP answer counts, including a redirect to `/login` — this decides
 * whether to start a server, and a running one that wants credentials is still
 * a running one.
 *
 * An abort is re-thrown rather than reported as "not answering": swallowing it
 * would let a cancelled command fall through and spawn a server the user just
 * asked to stop.
 */
async function isAnswering(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await insecureFetch(url, { signal, redirect: 'manual' });
    // Drain the body so the socket is released rather than left for the GC.
    await response.arrayBuffer().catch(() => undefined);
    return true;
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    return false;
  }
}
