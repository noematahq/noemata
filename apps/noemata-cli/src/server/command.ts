import { format, parseArgs } from 'node:util';
import * as clack from '@clack/prompts';
import { gracefulExit } from 'exit-hook';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { LOG_LEVEL_OPTIONS } from '@noemata/app-bootstrap/log_level_options.ts';
import { isParseArgsError } from '@noemata/std/server/parse_args_error.ts';
import { printHelp } from '@noemata/app-bootstrap/print_help.ts';
import { reportUsageError } from '@noemata/app-bootstrap/report_usage_error.ts';
import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import { assertProjectEnvPrepared } from '../init/env/project_env_prepared.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { worktreeScopedConfig } from '../project/worktree_scope.ts';
import { buildManagedServerConfig } from '../services/noemata/write_config.ts';
import { ensureServerCertificateReported } from '../services/noemata/ensure_certificate.ts';
import { assertManagedLocalApp, resolveProdServerEntry } from '../services/noemata/start.ts';
import { loadProjectEnv } from '../services/project_env.ts';
import { isServiceUnsupportedError } from '../services/service_start.ts';
import { TLSToolingNotFoundError } from '../util/tls_errors.ts';
import { serverStopTimeoutMs } from '../services/process/shutdown_timing.ts';
import { forwardFlags } from './forward_flags.ts';
import { registerServerPidFiles, ServerAlreadyRunningError } from './server_pid_files.ts';
import { serveInProcess } from './serve_in_process.ts';

const USAGE = 'noemata server [--project <path>] [--debug | --trace]';

const DESCRIPTION =
  'Run the Noemata server in this process, attached, with no supervisor — one Node process ' +
  'instead of the two `up` needs. For deployments that already supervise it (a container ' +
  'runtime, systemd, or a terminal you keep open), where the respawn monitor is overhead and ' +
  'a crash should surface rather than be restarted in place. Starts only the server: ' +
  'ClickHouse and the OTel collector are left to `noemata compose up`. Always runs ' +
  'the prebuilt server bundle — there is no development mode.';

const OPTIONS = {
  project: {
    type: 'string',
    short: 'p',
    description: 'Path to the project directory (defaults to the nearest ancestor).',
  },
  ...LOG_LEVEL_OPTIONS,
  help: { type: 'boolean', short: 'h', default: false, description: 'Show this help and exit.' },
} satisfies RunOptionsConfig;

/**
 * `noemata server` — host the Noemata server in this process.
 *
 * Unlike every other command this one does not run inside the `@noemata/workspace`
 * `run` harness. It hands the process to the server bundle, whose own harness
 * parses the forwarded flags and owns config loading, telemetry and shutdown;
 * standing a second telemetry pipeline up alongside it costs more resident
 * memory than the supervisor process this command exists to avoid. See
 * {@link serveInProcess}.
 */
export async function runServerCommand(): Promise<void> {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      allowNegative: true,
      options: OPTIONS,
    });

    if (values.help) {
      printHelp({ usage: USAGE, description: DESCRIPTION, options: OPTIONS });
      gracefulExit(0);
      return;
    }
    // Never prompts or scaffolds: this is the unattended path, and a server
    // start is no place to begin a setup wizard. Reports and exits 1 when there
    // is nothing to adopt.
    const project = await resolveProject({
      cwd: process.cwd(),
      interactive: false,
      projectDir: values.project,
    });

    // The launch preconditions are checked first, so a project we could never
    // serve fails without writing to disk.
    assertManagedLocalApp(project.config);
    const entry = resolveProdServerEntry();

    const paths = getProjectPaths(project);
    await assertProjectEnvPrepared(project);

    await loadProjectEnv(paths);
    // The managed layer `compose up` writes as `server.yml`, built in memory.
    const serverConfig = await buildManagedServerConfig(
      paths,
      worktreeScopedConfig(project),
      project.worktreeName,
    );

    // The server config points `api.server.tls.file` at a certificate the
    // server opens on start, so it has to exist by now. A no-op unless the
    // project asked for `mkcert`/`self-signed`.
    ensureServerCertificateReported(paths, project.config, { interactive: false });

    await registerServerPidFiles(paths, serverStopTimeoutMs(project.config));

    await serveInProcess(
      entry,
      project,
      paths,
      serverConfig,
      forwardFlags(LOG_LEVEL_OPTIONS, values),
    );
  } catch (err) {
    reportAndExit(err);
  }
}

/**
 * Turn a startup failure into a reported message and an exit code.
 *
 * `server` runs outside the `run` harness, so nothing else would: an error
 * escaping here reaches `main.ts`'s top-level await as an unhandled rejection,
 * which prints a bare stack with no indication of which step failed. The
 * terminal branch is deliberately catch-all for that reason.
 */
function reportAndExit(err: unknown): void {
  if (GracefulExitError.is(err)) {
    // Already reported by whoever threw it — or a shutdown signal, whose code
    // is the message.
    gracefulExit(err.exitCode);
    return;
  }
  if (isParseArgsError(err)) {
    reportUsageError(err.message, USAGE);
    if (process.argv.includes('--dev') || process.argv.includes('--prod')) {
      clack.log.info(
        '`noemata server` always runs the prebuilt server bundle. For hot-reload from source, use `noemata compose up --dev`.',
      );
    }
    gracefulExit(1);
    return;
  }
  if (
    isServiceUnsupportedError(err) ||
    TLSToolingNotFoundError.is(err) ||
    ServerAlreadyRunningError.is(err)
  ) {
    clack.log.error(err.message);
    gracefulExit(1);
    return;
  }
  clack.log.error(format(err));
  gracefulExit(1);
}
