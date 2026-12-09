import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { SERVER_BUILD_BUNDLE } from '@noemata/noemata-app/server/build_paths.ts';
import { NOEMATA_PROJECT_DIR_ENV } from '@noemata/app-config/config_files.ts';
import { NOEMATA_ROOT_DIR_ENV } from '@noemata/workspace/constants.ts';
import { LOG_FORMAT_ENV } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import { findMonorepoRoot } from '@noemata/workspace/monorepo_root.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { SELF_ENTRY } from '../../self_entry.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { IS_PUBLISHED_BUNDLE } from '../../published_bundle.ts';
import { ServiceUnsupportedError, type ServiceStart } from '../service_start.ts';
import { DevLaunchUnavailableError } from './dev_launch_errors.ts';

/**
 * The monorepo root to launch dev mode from, or `null` when there is none.
 *
 * `bundled` is not redundant with the walk: an install can sit inside our own
 * repo (a dogfooded `pnpm add noemata`), where the walk succeeds. Taken as a
 * parameter rather than read from the module so the bundled branch — the one
 * that can only be true in a published artifact — is testable.
 */
export function resolveDevMonorepoRoot(modulePath: string, bundled: boolean): string | null {
  return bundled ? null : findMonorepoRoot(path.dirname(modulePath));
}

const DEV_MONOREPO_ROOT: string | null = resolveDevMonorepoRoot(
  fileURLToPath(import.meta.url),
  IS_PUBLISHED_BUNDLE,
);

/**
 * Why dev mode is unavailable, which is not always "you installed this". A
 * source checkout whose root `package.json` is unreadable or renamed lands here
 * too, and telling that developer to run `--prod` would be a dead end.
 */
export const DEV_LAUNCH_HINT: string = IS_PUBLISHED_BUNDLE
  ? 'Development mode serves the UI from the Noemata monorepo source, which this ' +
    'installed CLI does not have. Start the prebuilt server instead with `noemata compose up --prod`.'
  : 'Development mode needs the Noemata monorepo root, and no `package.json` named ' +
    '`noemata-monorepo` was found above this CLI. Check that the repository root ' +
    'manifest is present and readable.';

/**
 * Whether the development launch path is usable here. Dev mode serves the
 * UI from source via `pnpm dev` and watches the integration pack sources, which
 * only works from inside the monorepo; an installed package has neither, so
 * this returns false and `noemata compose up` (without an explicit `--dev`/`--prod`)
 * falls back to the prebuilt production bundle.
 */
export function isDevLaunchAvailable(): boolean {
  return DEV_MONOREPO_ROOT !== null;
}

/**
 * Reject a `dev` request the launch path can't honour. Every entry point that
 * accepts a dev flag calls this before doing any work, so the throw below is
 * the backstop rather than the reporting path.
 */
export function assertDevLaunchAvailable(dev: boolean): void {
  if (dev && DEV_MONOREPO_ROOT === null) {
    throw new DevLaunchUnavailableError(DEV_LAUNCH_HINT);
  }
}

function requireDevMonorepoRoot(): string {
  if (DEV_MONOREPO_ROOT === null) {
    throw new DevLaunchUnavailableError(DEV_LAUNCH_HINT);
  }
  return DEV_MONOREPO_ROOT;
}

export const PROD_BUILD_HINT =
  'Noemata UI production build not found. Build it with ' +
  '`pnpm --filter @noemata/noemata-app build`, or start in development mode with ' +
  '`noemata compose up --dev`.';

/**
 * The prebuilt server bundle vendored inside the published `noemata` package,
 * for a CLI entry at `<pkg>/main.js`. `build_cli.ts` copies the app's `.build`
 * tree to `<pkg>/vendor/app/.build`, so this path exists only in an installed
 * package. In the monorepo it is absent and resolution falls back to the
 * workspace `@noemata/noemata-app` export.
 *
 * Anchored to the CLI *entry*, never to this module's `import.meta.url`: the
 * CLI bundle splits, so this module is emitted into `<pkg>/chunks/` and its own
 * URL is one directory too deep. Taken as a parameter so that assumption is
 * testable without a published install.
 */
export function resolveVendoredServerEntry(cliEntry: string): string {
  return path.join(path.dirname(cliEntry), 'vendor', 'app', SERVER_BUILD_BUNDLE);
}

/**
 * Resolve the prebuilt server entry. Both layouts below resolve the entry
 * *inside its build directory*, which is what makes them work: the bundle is
 * split, so `node <entry>` loads sibling chunks by relative path and the entry
 * can never be copied out on its own.
 *
 * Two layouts are supported without dev-only tooling or workspace assumptions:
 * - Installed package: the bundle is vendored beside the CLI entry, found by
 *   {@link resolveVendoredServerEntry} from {@link SELF_ENTRY}.
 * - Monorepo/dev: `@noemata/noemata-app` declares the bundle as its
 *   `./server-bundle` export (`apps/noemata-app/.build/server/start.mjs`),
 *   resolved through the module system.
 *
 * Returns `null` when neither is present (e.g. the app hasn't been built yet).
 */
function tryResolveProdServerEntry(): string | null {
  const vendored = resolveVendoredServerEntry(SELF_ENTRY);
  if (existsSync(vendored)) {
    return vendored;
  }
  let entry: string;
  try {
    entry = fileURLToPath(import.meta.resolve('@noemata/noemata-app/server-bundle'));
  } catch {
    return null;
  }
  return existsSync(entry) ? entry : null;
}

/**
 * Whether the prebuilt production server bundle is available to launch.
 * `noemata compose up --prod` uses this to fail fast with {@link PROD_BUILD_HINT}
 * instead of silently skipping the UI.
 */
export function isProdServerBuildAvailable(): boolean {
  return tryResolveProdServerEntry() !== null;
}

/**
 * The directory the launched server resolves `ROOT_DIR` to, and hence where it
 * reads the workspace-global config layer from. Development runs `pnpm dev`
 * from the monorepo, so the server discovers the monorepo root itself; the
 * production bundle is pinned to the project dir via `NOEMATA_ROOT_DIR` (see
 * {@link buildNoemataStart}). Callers that must predict the server's config —
 * the port preflight — have to load the same layer.
 */
export function getServerRootDir(project: Project, dev: boolean): string {
  return dev ? requireDevMonorepoRoot() : project.dir;
}

/**
 * The prebuilt server entry to launch, or {@link ServiceUnsupportedError} when
 * the app has not been built. Shared by the spawn path
 * ({@link buildNoemataStart}) and the in-process path (`noemata server`).
 */
export function resolveProdServerEntry(): string {
  const entry = tryResolveProdServerEntry();
  if (entry === null) {
    throw new ServiceUnsupportedError(PROD_BUILD_HINT);
  }
  return entry;
}

/**
 * Throw unless this project has a Noemata UI that the CLI launches itself.
 * Shared by {@link buildNoemataStart} and `noemata server` so both reject the
 * same configurations with the same explanation.
 */
export function assertManagedLocalApp(config: ProjectConfig): void {
  if (!config.app) {
    throw new ServiceUnsupportedError('Noemata UI is not configured for this project.');
  }
  if (fromExternalVariant(config.app).type === 'external') {
    throw new ServiceUnsupportedError(
      'External Noemata UI instances are not managed by the Noemata CLI.',
    );
  }
}

/**
 * Environment for the spawned production server bundle.
 *
 * `NOEMATA_PROJECT_DIR` makes `getNoemataConfigSources()` layer the project's
 * `server.yml` / `server.overrides.yml` on top of the workspace-global config.
 * `NOEMATA_ROOT_DIR` pins the server's root-relative defaults (config lookup,
 * default `data.dir`) to the project rather than to whatever `ROOT_DIR` would
 * fall back to inside an installed package.
 *
 * `NODE_COMPILE_CACHE` lets Node reuse the V8 code cache for the ~7 MB bundle
 * instead of recompiling it every start: measured 199 ms → 171 ms to the
 * readiness sentinel, for ~1.7 MB on disk and no RSS cost. Node only writes the
 * cache when the process exits cleanly, so the first start after a build (or
 * after a crash/SIGKILL) populates it and the next one collects the win.
 */
export function buildProdServerEnv(project: Project, paths: ProjectPaths): Record<string, string> {
  return {
    [NOEMATA_PROJECT_DIR_ENV]: project.dir,
    [NOEMATA_ROOT_DIR_ENV]: getServerRootDir(project, false),
    NODE_COMPILE_CACHE: paths.compileCacheDir,
  };
}

/**
 * Where the spawned server's stdout ends up, which only the caller knows.
 *
 * `read` covers both `up` modes — attached re-emits it to this process's
 * stdout, supervised writes it to a log file. `discarded` is `stdio: 'ignore'`,
 * where rendering costs a `pino-pretty` worker to write into a closed pipe.
 */
export interface NoemataStartOptions {
  dev: boolean;
  logs: 'read' | 'discarded';
}

/**
 * Ask the server for `pretty` logs only when a person will see them.
 *
 * The server's own stdout is always a pipe here — every launch path reads it
 * for the readiness sentinel — so it would default to `json` on its own. A
 * terminal on this process's stdout is what says the output reaches a person,
 * but only if the caller keeps it at all.
 */
function serverLogFormatEnv(logs: 'read' | 'discarded'): Record<string, string> {
  return logs === 'read' && process.stdout.isTTY ? { [LOG_FORMAT_ENV]: 'pretty' } : {};
}

/**
 * Start the Noemata UI server and point its config loader at the active
 * project.
 *
 * Two launch modes, selected by `dev`:
 * - Production (default): spawn the prebuilt server bundle directly. No
 *   pnpm, no source, no workspace assumptions — runnable from an installed
 *   `@noemata/noemata-app`.
 * - Development (`noemata compose up --dev`): run the server from source under the
 *   file watcher (`pnpm dev` → `watch src/server/start.ts --dev`) for Vite
 *   HMR, restart-on-change, and per-worktree database/port scoping. This is
 *   the only branch that touches dev-only tooling, and it only runs inside
 *   the monorepo. It deliberately skips the production env of
 *   {@link buildProdServerEnv}: `NODE_COMPILE_CACHE` would be inherited by
 *   `pnpm` and the whole Vite toolchain rather than the one bundle it was
 *   measured against, and dev startup is dominated by Vite's own caches.
 *
 * Readiness comes from the server's own `[noemata:ready]` sentinel on stdout,
 * written once `listen` resolves. A port probe was tried first and is wrong
 * here: it cannot tell our server from anything else already bound to that
 * port, so a collision reported a healthy Noemata that had in fact crashed.
 * The sentinel also spares this function from re-deriving the bound port, which
 * has to agree with the server's own resolution to mean anything.
 */
export function buildNoemataStart(
  project: Project,
  paths: ProjectPaths,
  { dev, logs }: NoemataStartOptions,
): ServiceStart {
  assertManagedLocalApp(project.config);

  const base = {
    env: {
      [NOEMATA_PROJECT_DIR_ENV]: project.dir,
      ...serverLogFormatEnv(logs),
    },
    readiness: { sentinel: {} },
  } satisfies Partial<ServiceStart>;

  if (dev) {
    return { ...base, command: ['pnpm', 'dev'], cwd: requireDevMonorepoRoot() };
  }

  const entry = resolveProdServerEntry();
  // `entry` is `<appRoot>/.build/server/start.mjs`; run from the app root.
  // The bundle locates its own assets via `NOEMATA_UI_ROOT_DIR`, so cwd is
  // not load-bearing — this just keeps it predictable.
  return {
    ...base,
    env: { ...base.env, ...buildProdServerEnv(project, paths) },
    command: ['node', entry, '--no-dev'],
    cwd: path.resolve(path.dirname(entry), '../..'),
  };
}
