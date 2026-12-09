import path from 'node:path';
import type { Project } from '@noemata/project-config/project_config.ts';
import { ENV_FILE_NAME } from '@noemata/deployment/env/env_file.ts';
import { NOEMATA_PROJECT_CONFIG, NOEMATA_PROJECT_LOCAL_CONFIG } from './project_files.ts';

/**
 * Filesystem layout for a Noemata project. Noemata owns the project directory,
 * so config lives under a single generic `config/` tree and all machine-local,
 * regenerable state under `.data/`.
 *
 * Versioned (committed to git):
 * - `noemata.json`                       — user intent (`Project.config`) + project marker
 * - `noemata.lock.json`                  — pinned binary versions
 * - `config/server/server.overrides.yml` — user-authored server overrides (loaded second)
 * - `config/clickhouse/config.d/zz-overrides.xml`, `config/collector/overrides/zz-overrides.yml`
 *                                        — empty per-service override stubs
 *
 * Local state (gitignored — see `update_gitignore.ts`):
 * - `noemata.local.json`                 — settings for this machine (`Project.local`)
 * - `config/server/server.yml`           — generated server runtime config
 * - `config/clickhouse/`, `config/collector/` (except the `*overrides*` stubs) — generated service configs
 * - `.data/schemas/`             — generated JSON Schemas for `noemata.json` / `*.frame.json`
 * - `.data/run/`, `log/`, `tls/`, `clickhouse/data/`, `collector/storage/`,
 *   `compile-cache/`, `tracked.json`
 * - `.data/runs/`, `.data/screenshots/` — default output of `noemata run` and `noemata screenshot`
 * - `.env`                               — secrets
 */

export const CONFIG_DIR = 'config';
export const STATE_DIR = '.data';
const RUN_DIR = 'run';
const LOG_DIR = 'log';
const COMPILE_CACHE_DIR = 'compile-cache';
const COORDINATION_DIR = 'coordination';
/** Default directory of `noemata run` reports, under the state directory. */
export const RUNS_DIR = 'runs';
/** Default directory of `noemata screenshot` images, under the state directory. */
export const SCREENSHOTS_DIR = 'screenshots';

const VERSIONS_LOCK_FILE = 'noemata.lock.json';

export const SERVER_DIR = 'server';
export const SERVER_CONFIG_FILE = 'server.yml';
export const SERVER_OVERRIDES_CONFIG_FILE = 'server.overrides.yml';

const CLICKHOUSE_DIR = 'clickhouse';
const CLICKHOUSE_CONFIG_FILE = 'config.xml';
const CLICKHOUSE_USERS_FILE = 'users.xml';
const CLICKHOUSE_CONFIG_OVERRIDES_DIR = 'config.d';
const CLICKHOUSE_USERS_OVERRIDES_DIR = 'users.d';
/** Filename within `config.d/` and `users.d/` used for the managed overlay. */
const CLICKHOUSE_MANAGED_OVERRIDE = '00-noemata.xml';
/**
 * User override stub written into `config.d/`. Sorts after the managed
 * `00-noemata.xml`, so ClickHouse (lexical merge, later wins) lets it override.
 */
const CLICKHOUSE_OVERRIDES_FILE = 'zz-overrides.xml';

const TLS_DIR = 'tls';

const COLLECTOR_DIR = 'collector';
const COLLECTOR_CONFIG_FILE = 'collector.yml';
const COLLECTOR_OVERRIDES_DIR = 'overrides';
/**
 * User override stub written into the collector's `overrides/`. Sorts last, so
 * the collector (alphabetical `--config` merge, later wins) lets it override.
 */
const COLLECTOR_OVERRIDES_FILE = 'zz-overrides.yml';

/**
 * Retained copy of the bytes Noemata last installed for each integration frame
 * pack, mirrored at `.data/packs/@<id>/` alongside its `.pack.json` manifest.
 *
 * This is the merge base — `shipped_old`. The pack install compares it against both the
 * current source and what's on disk to tell "the user edited this" apart from
 * "upstream changed this", which the manifest hash alone can't do once we want to
 * show *what* changed. Lives under `.data/` (gitignored) so the pack directory
 * holds only pack content, never bookkeeping.
 */
export const PACKS_DIR = 'packs';

export const SCHEMAS_DIR = 'schemas';
// Every other file in `.data/schemas/` is named by its document's `$id`, which
// `FILE_KINDS` in `@noemata/frames-store` lists per authored file kind.
const PROJECT_SCHEMA_FILE = 'project.json';
const PROJECT_LOCAL_SCHEMA_FILE = 'project.local.json';

export interface ProjectPaths {
  /** Directory containing `noemata.json`. */
  root: string;
  /** Path to `noemata.json` itself. */
  projectFile: string;
  /** Path to `noemata.local.json`, created when a command writes local settings. */
  localFile: string;
  /** Path to `.env`. */
  envFile: string;
  /** Versioned config tree: `<root>/config/`. */
  configDir: string;
  /** Local state directory: `<root>/.data/`. */
  stateDir: string;
  /** PID file directory: `<root>/.data/run/`. */
  runDir: string;
  /** Log file directory: `<root>/.data/log/`. */
  logDir: string;
  /** SQLite coordination state: `<root>/.data/coordination/`. */
  coordinationDir: string;
  /**
   * V8 code cache for the spawned production server (`NODE_COMPILE_CACHE`),
   * at `<root>/.data/compile-cache/`. Node creates it, writes it at a clean
   * exit, and keys entries by source hash, so it never goes stale — a server
   * upgrade simply leaves the previous build's ~1.7 MB behind in a directory
   * that is already regenerable.
   */
  compileCacheDir: string;
  /** Per-project lock file recording the concrete installed versions. */
  versionsLock: string;
  server: {
    dir: string;
    /** Managed `server.yml` — generated Noemata runtime config. */
    configFile: string;
    /** User-authored `server.overrides.yml`, layered on top of `server.yml`. */
    overridesFile: string;
  };
  clickhouse: {
    dir: string;
    /** Managed base `config.xml` passed to `clickhouse-server --config-file=…`. */
    configFile: string;
    /** Managed base `users.xml`. */
    usersFile: string;
    configOverridesDir: string;
    usersOverridesDir: string;
    /** Managed XML overlay written into `config.d/`. */
    managedConfigOverride: string;
    /** Managed XML overlay written into `users.d/`. */
    managedUsersOverride: string;
    /** Empty user override stub written into `config.d/` (create-if-missing). */
    overridesFile: string;
    /** Where ClickHouse will write its data (under `.data/`). */
    dataDir: string;
  };
  collector: {
    dir: string;
    configFile: string;
    overridesDir: string;
    /** Empty user override stub written into `overrides/` (create-if-missing). */
    overridesFile: string;
    /**
     * Where the collector persists its `file_storage` state — read offsets
     * for `file_log` receivers — so a restart resumes where it left off
     * instead of skipping to the end of each file. Runtime state, so it
     * lives under `.data/` rather than the versioned `config/` tree.
     */
    storageDir: string;
  };
  /**
   * Generated server TLS certificate (under `.data/`, gitignored). The
   * cert is local-state — machine-specific and regenerable — so it never lands
   * in the versioned config; `server.yml` points `api.server.tls.file` here.
   */
  tls: {
    dir: string;
    cert_path: string;
    key_path: string;
  };
  /**
   * Generated JSON Schemas for editor validation, written under
   * `.data/schemas/` on every config write (gitignored, regenerated).
   * `noemata.json` and installed `*.frame.json` files point their `$schema` here.
   *
   * Only the files something else has to *name* get an entry. The rest —
   * `blocks.json`, `db.json`, the overlay schemas — are written to
   * their document's `$id` under {@link dir} and reached by `$ref`.
   */
  schemas: {
    dir: string;
    /** JSON Schema for `noemata.json` (the {@link ProjectConfig}). */
    projectSchema: string;
    /** JSON Schema for `noemata.local.json` (the {@link ProjectLocalConfig}). */
    projectLocalSchema: string;
  };
}

export function getProjectPaths(project: Project): ProjectPaths {
  const root = project.dir;
  const configDir = path.join(root, CONFIG_DIR);
  const stateDir = path.join(root, STATE_DIR);
  const serverDir = path.join(configDir, SERVER_DIR);
  const clickhouseDir = path.join(configDir, CLICKHOUSE_DIR);
  const collectorDir = path.join(configDir, COLLECTOR_DIR);
  const schemasDir = path.join(stateDir, SCHEMAS_DIR);

  return {
    root,
    projectFile: path.join(root, NOEMATA_PROJECT_CONFIG),
    localFile: path.join(root, NOEMATA_PROJECT_LOCAL_CONFIG),
    envFile: path.join(root, ENV_FILE_NAME),
    configDir,
    stateDir,
    runDir: path.join(stateDir, RUN_DIR),
    logDir: path.join(stateDir, LOG_DIR),
    coordinationDir: path.join(stateDir, COORDINATION_DIR),
    compileCacheDir: path.join(stateDir, COMPILE_CACHE_DIR),
    versionsLock: path.join(root, VERSIONS_LOCK_FILE),
    server: {
      dir: serverDir,
      configFile: path.join(serverDir, SERVER_CONFIG_FILE),
      overridesFile: path.join(serverDir, SERVER_OVERRIDES_CONFIG_FILE),
    },
    clickhouse: {
      dir: clickhouseDir,
      configFile: path.join(clickhouseDir, CLICKHOUSE_CONFIG_FILE),
      usersFile: path.join(clickhouseDir, CLICKHOUSE_USERS_FILE),
      configOverridesDir: path.join(clickhouseDir, CLICKHOUSE_CONFIG_OVERRIDES_DIR),
      usersOverridesDir: path.join(clickhouseDir, CLICKHOUSE_USERS_OVERRIDES_DIR),
      managedConfigOverride: path.join(
        clickhouseDir,
        CLICKHOUSE_CONFIG_OVERRIDES_DIR,
        CLICKHOUSE_MANAGED_OVERRIDE,
      ),
      managedUsersOverride: path.join(
        clickhouseDir,
        CLICKHOUSE_USERS_OVERRIDES_DIR,
        CLICKHOUSE_MANAGED_OVERRIDE,
      ),
      overridesFile: path.join(
        clickhouseDir,
        CLICKHOUSE_CONFIG_OVERRIDES_DIR,
        CLICKHOUSE_OVERRIDES_FILE,
      ),
      dataDir: path.join(stateDir, CLICKHOUSE_DIR, 'data'),
    },
    collector: {
      dir: collectorDir,
      configFile: path.join(collectorDir, COLLECTOR_CONFIG_FILE),
      overridesDir: path.join(collectorDir, COLLECTOR_OVERRIDES_DIR),
      overridesFile: path.join(collectorDir, COLLECTOR_OVERRIDES_DIR, COLLECTOR_OVERRIDES_FILE),
      storageDir: path.join(stateDir, COLLECTOR_DIR, 'storage'),
    },
    tls: {
      dir: path.join(stateDir, TLS_DIR),
      cert_path: path.join(stateDir, TLS_DIR, 'cert.pem'),
      key_path: path.join(stateDir, TLS_DIR, 'key.pem'),
    },
    schemas: {
      dir: schemasDir,
      projectSchema: path.join(schemasDir, PROJECT_SCHEMA_FILE),
      projectLocalSchema: path.join(schemasDir, PROJECT_LOCAL_SCHEMA_FILE),
    },
  };
}
