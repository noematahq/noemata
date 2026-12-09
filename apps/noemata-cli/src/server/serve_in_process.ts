import { enableCompileCache } from 'node:module';
import { pathToFileURL } from 'node:url';
import { NOEMATA_SERVER_CONFIG_ENV } from '@noemata/app-config/config_files.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../project/project_paths.ts';
import { buildProdServerEnv } from '../services/noemata/start.ts';

/**
 * Host the prebuilt server bundle at {@link entry} in *this* process and resolve
 * once it is listening. The bundle reads {@link serverConfig} as the project's
 * managed config layer, in place of `config/server/server.yml`.
 *
 * The bundle's entry is a top-level `await serve(…)`, so importing it runs the
 * server and the import settles when `listen` has resolved. Nothing keeps this
 * function on the stack afterwards — the process stays alive because the
 * listening socket keeps the event loop non-empty, which is why `main.ts` must
 * not `gracefulExit` after `server` returns.
 *
 * The bundle owns everything from here: its own arg parsing, config loading,
 * telemetry, and shutdown hooks. That is the point — the CLI deliberately does
 * not stand up a second telemetry pipeline alongside it (measured at ~63 MB of
 * resident memory for the duplicate OTel SDK and pino worker), so `server` is
 * the one command that does not run inside the `@noemata/workspace` `run`
 * harness.
 *
 * {@link serverArgs} are the harness flags the bundle understands (`--debug`,
 * `--trace`, `--silent`), forwarded verbatim. `argv` is rewritten wholesale
 * rather than appended to, because the CLI's own `--project` flag would be
 * rejected by the bundle's strict `parseArgs`.
 */
export async function serveInProcess(
  entry: string,
  project: Project,
  paths: ProjectPaths,
  serverConfig: Record<string, unknown>,
  serverArgs: readonly string[],
): Promise<void> {
  // The same environment `up --prod` hands the spawned bundle, so the two
  // launch paths resolve identical config: the project's `server.yml` layer and
  // root-relative defaults.
  Object.assign(process.env, buildProdServerEnv(project, paths), {
    [NOEMATA_SERVER_CONFIG_ENV]: JSON.stringify(serverConfig),
  });

  // `NODE_COMPILE_CACHE` is only read at process start, so the variable set
  // above does nothing for a bundle we import ourselves. This is the runtime
  // equivalent, and it reads that same variable when called without arguments —
  // keeping `buildProdServerEnv` the single place the cache location is decided.
  enableCompileCache();

  process.argv = [process.argv[0], entry, '--no-dev', ...serverArgs];
  await import(pathToFileURL(entry).href);
}
