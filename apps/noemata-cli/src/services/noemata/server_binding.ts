import get from 'lodash-es/get.js';
import {
  getWorktreePortOffset,
  resolveServerPort,
  SERVER_BASE_PORT,
} from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { getServerScheme } from '@noemata/app-config/config/api/server_config.ts';
import { loadConfig } from '@noemata/app-config/load/load.ts';
import { loadAppConfigSchema } from '@noemata/app-config/load/resolve_app_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { getWorkspaceConfigFiles } from '@noemata/app-config/config_files.ts';
import { loadConfigSources } from '@noemata/app-config/load/load_config_sources.ts';
import { parseEnvVars } from '@noemata/app-config/load/parse_env_vars.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { worktreeScopedConfig } from '../../project/worktree_scope.ts';
import { getServerRootDir } from './start.ts';
import { buildNoemataConfig } from './write_config.ts';

/**
 * Where the noemata-app server this project manages will actually listen, and
 * how it is reached — resolved the way the server itself resolves it.
 *
 * `noemata.json` only *seeds* that: the CLI derives `api.server` into the
 * managed `server.yml`, and the server then merges `server.overrides.yml`, the
 * workspace-global config and `NOEMATA_*` variables over it. Anything that has
 * to agree with the running server — the port preflight, the URL `up` prints
 * and opens — must therefore read the merged answer, not `app.local.port`.
 */
export interface ServerBinding {
  /** The port the server binds. */
  port: number;
  /** The host it binds — `api.server.hostname`, `localhost` unless configured. */
  hostname: string;
  /** The scheme peers reach it on, from `api.server.tls`. */
  scheme: 'http' | 'https';
  /**
   * Whether `noemata.json` is still what decides the port. `false` when a layer
   * this project doesn't own sets `api.server.port` — in which case rewriting
   * `app.local.port` cannot move the server and a port shift is pointless.
   *
   * Only `server.overrides.yml` and `NOEMATA_*` can be that layer: both are
   * merged after the generated `server.yml`, whereas the workspace-global
   * config is merged before it and a local app always writes a literal port.
   */
  portFromProject: boolean;
}

export interface ResolveServerBindingOptions {
  project: Project;
  paths: ProjectPaths;
  /**
   * Which launch mode the server will run in. It decides both where the
   * workspace-global config layer lives and how a surviving `'auto'` port
   * resolves (per-worktree in development, the base port in production) —
   * exactly as `serve()` does it.
   */
  dev: boolean;
  /**
   * The environment the server would start with, for `NOEMATA_*` overrides.
   * Callers that loaded the project's `.env` into `process.env` pass
   * `process.env`. `readProjectEnv` builds it without changing `process.env`.
   */
  env: NodeJS.ProcessEnv;
  logger: Logger;
}

/**
 * Resolve the {@link ServerBinding} for this project's managed UI server, or
 * `null` when there is none to resolve — the app is `external` (someone else
 * runs it) or absent from `noemata.json`.
 *
 * The sources are the ones the launched server loads, in its order: the
 * workspace-global config, the project's managed `server.yml`, its
 * `server.overrides.yml`, then `NOEMATA_*` variables. The `server.yml` layer is
 * passed in memory rather than read from disk — the preflight runs before the
 * service-config write rewrites it, so the file still describes the previous run
 * (and on a first `compose up` doesn't exist at all).
 */
export async function resolveServerBinding(
  options: ResolveServerBindingOptions,
): Promise<ServerBinding | null> {
  const { project, paths, dev, env, logger } = options;

  const app = project.config.app ? fromExternalVariant(project.config.app) : undefined;
  if (app?.type !== 'local') {
    return null;
  }

  const overriding = [paths.server.overridesFile];

  const [config, overridingConfigs, schema] = await Promise.all([
    loadConfig({
      env,
      sources: [
        ...getWorkspaceConfigFiles(getServerRootDir(project, dev)),
        buildNoemataConfig(paths, worktreeScopedConfig(project), project.worktreeName),
        ...overriding,
      ],
      logger,
    }),
    loadConfigSources({ sources: overriding, logger }),
    loadAppConfigSchema(),
  ]);

  const { port: configuredPort, hostname, tls } = config.api.server;
  // `'auto'` only survives the merge when a layer above `server.yml` sets it —
  // what the CLI derives is already a literal. Resolve it as `serve()` would.
  const port =
    typeof configuredPort === 'number'
      ? configuredPort
      : dev
        ? resolveServerPort(configuredPort, getWorktreePortOffset(project.worktreeName))
        : SERVER_BASE_PORT;

  // Asked of the overriding layers themselves rather than by comparing the
  // merged port with the project's: an override that happens to name the same
  // port still owns it, and reads as "unset" to any comparison.
  const pinned = [...overridingConfigs, parseEnvVars({ schema, logger, env })].some(
    declaresServerPort,
  );

  return {
    port,
    hostname,
    scheme: getServerScheme({ tls }),
    portFromProject: !pinned,
  };
}

/** Whether a raw config layer sets `api.server.port`, however it spells the path. */
function declaresServerPort(config: Record<string, unknown>): boolean {
  return get(config, ['api', 'server', 'port']) !== undefined;
}
