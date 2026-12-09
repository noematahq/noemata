import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import {
  ClickHouseChannel,
  type ClickHouseCoordination,
} from '@noemata/clickhouse/client/channel.ts';
import { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import { createClickHouseDBEngineForConnection } from '@noemata/clickhouse/db/create_clickhouse_db_engine_for_connection.ts';
import type { ClickHouseQuerySettings } from '@noemata/clickhouse/shared/db/clickhouse_dispatch.ts';
import type { ResourceLedgerReader } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import { clickHouseClusterName } from '@noemata/clickhouse/shared/db/clickhouse_cluster_name.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { PlanDemandDriver } from '@noemata/frames/shared/db/resources/plan_demand_analysis.ts';
import { resolveClickHouseClusterName } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import type { DBConnectionConfig } from '@noemata/app-config/config/db/db_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { withAbort } from '@noemata/std/abort.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { openSecretEnvironment } from '@noemata/deployment/secrets/secret_environment.ts';
import type { SecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import { withInterruptSignal } from '../../util/with_interrupt_signal.ts';
import { deriveDeploymentName } from '../deployment/deployment_name.ts';
import { loadProjectEnv } from '../../services/project_env.ts';
import { resolveCurrentUser } from '../current_user.ts';
import { loadServerConfig } from '../deployment/load_server_config.ts';
import { getProjectPaths } from '../project_paths.ts';
import { worktreeScopedConfig } from '../worktree_scope.ts';
import { assertClickHouseAccountAccepted } from './check_clickhouse_account.ts';
import { checkConnectivity } from './check_connectivity.ts';
import {
  deriveClickHouseConnection,
  deriveClickHouseMaxClientConnections,
} from './derive_clickhouse_db.ts';
import { ProjectDBUnavailableError } from './project_db_errors.ts';

/** The ClickHouse account of a CLI command. */
export interface ProjectDBAccess {
  /**
   * The current user. Every statement of the command runs as this account,
   * and revisions and drafts are recorded under its username.
   */
  user: BasicAuth;
}

/** A ClickHouse connection opened by {@link ProjectDB.connect}. */
export interface ProjectConnection {
  channel: ClickHouseChannel;
  /** The connection used for statements in `database`. */
  connection: ClickHouseConnection;
  /** The address and shared settings of the channel. */
  clickhouse: DBConnectionConfig['clickhouse'];
  /** The database that holds telemetry tables. */
  database: string;
  /** The deployment name after applying the worktree scope. */
  deployment: string;
  access: ProjectDBAccess;
}

export interface ProjectConnectOptions {
  /** Coordination settings for the channel. Keeper statements use the connection's credentials. */
  coordination(): Promise<ClickHouseCoordination>;
  /** Request timeout in seconds, or `null` for the project's own. */
  requestTimeout: number | null;
}

export interface ProjectEngineOptions {
  /** ClickHouse settings sent with every query, over the deployment's own. */
  querySettings: ClickHouseQuerySettings | undefined;
  /** Returns the ledger reader for the engine's connection and its database. */
  ledger(connection: ClickHouseConnection, database: string): ResourceLedgerReader;
}

/**
 * Provides ClickHouse access for one CLI command. Resolves and validates the
 * accounts on the first call to {@link access}.
 */
export class ProjectDB {
  readonly project: Project;
  readonly logger: Logger;
  private configPromise: Promise<AppConfig> | null = null;
  private secretEnvironmentPromise: Promise<SecretEnvironment | null> | null = null;
  private accessPromise: Promise<ProjectDBAccess> | null = null;
  private readonly closers: (() => Promise<void>)[] = [];
  /** The deployment held open for {@link withDeploymentCoordinator}, and how to close it. */
  private deployment$: { coordinator: Promise<Coordinator>; close: () => Promise<void> } | null =
    null;

  constructor(project: Project, logger: Logger) {
    this.project = project;
    this.logger = logger;
  }

  /**
   * Returns the current user's credentials from the environment without
   * checking them against ClickHouse. Throws `MissingEnvError` when unset.
   */
  currentUser(): BasicAuth {
    return resolveCurrentUser();
  }

  /** The server config that the project's server loads. */
  serverConfig(): Promise<AppConfig> {
    this.configPromise ??= loadServerConfig(this.project, this.logger);
    return this.configPromise;
  }

  /**
   * Opens this command's environment secret values, with process variables
   * taking precedence over the project's `.env`. Returns `null` when the
   * server config does not allow environment secrets.
   */
  secretEnvironment(): Promise<SecretEnvironment | null> {
    this.secretEnvironmentPromise ??= this.serverConfig().then((config) =>
      openSecretEnvironment({
        secrets: config.secrets,
        process: process.env,
        envFile: getProjectPaths(this.project).envFile,
        logger: this.logger,
      }),
    );
    return this.secretEnvironmentPromise;
  }

  /**
   * Resolves the current user and validates the account with ClickHouse on
   * the first call.
   *
   * Throws `MissingEnvError` when the current user is unset,
   * `FileStoreAuthError` when ClickHouse rejects the account, or
   * `ProjectDBUnavailableError` when the validation fails.
   */
  access(): Promise<ProjectDBAccess> {
    this.accessPromise ??= this.resolveAccess();
    return this.accessPromise;
  }

  /** Opens a channel and connects as the current user. */
  async connect(options: ProjectConnectOptions): Promise<ProjectConnection> {
    const clickhouse = deriveClickHouseConnection(this.requireDB(), this.portOffset());
    // The account is checked first, so a rejected account is reported before a coordination error.
    const access = await this.access();
    const channel = await ClickHouseChannel.open(
      {
        ...clickhouse,
        ...(options.requestTimeout === null ? {} : { request_timeout: options.requestTimeout }),
        coordination: await options.coordination(),
      },
      null,
    );
    this.closers.push(() => channel.close());

    const connectivity = await checkConnectivity(() => channel.ping());
    if (!connectivity.ok) {
      throw new ProjectDBUnavailableError(
        `Cannot connect to ClickHouse at ${clickhouse.hosts}: ${connectivity.reason}`,
      );
    }
    const database = defaultDatabaseOf({ clickhouse });
    const connection = channel.as({ auth: access.user, database });
    if (!(connection instanceof ClickHouseConnection)) {
      throw new ProjectDBUnavailableError('Expected a ClickHouse connection.');
    }
    return { channel, connection, clickhouse, database, deployment: this.deployment(), access };
  }

  /**
   * Opens a frame-rendering engine for the project's ClickHouse and checks
   * that the backend is reachable.
   */
  async openEngine(options: ProjectEngineOptions): Promise<DBEngine> {
    const db = this.requireDB();
    const clickhouse = deriveClickHouseConnection(db, this.portOffset());
    const { user } = await this.access();
    // TODO(quiet-logger): Suppress autocomplete's unknown-table warnings during
    // parameter sampling. The ClickHouse driver logger is already disabled.
    const { engine, ping, close } = await createClickHouseDBEngineForConnection({
      clickhouse,
      auth: user,
      logger: this.logger,
      querySettings: options.querySettings,
      // Apply the client query limit to CLI renders. `noemata run` can issue a
      // page of queries concurrently.
      maxClientConnections: deriveClickHouseMaxClientConnections(db),
      deployment: this.deployment(),
      ledger: (connection) => options.ledger(connection, defaultDatabaseOf({ clickhouse })),
    });
    this.closers.push(close);

    const connectivity = await checkConnectivity(ping);
    if (!connectivity.ok) {
      throw new ProjectDBUnavailableError(
        `Cannot connect to ClickHouse at ${clickhouse.hosts}: ${connectivity.reason}`,
      );
    }
    return engine;
  }

  /**
   * The driver that compiles the project's statements without a connection:
   * the project's SQL driver for its deployment and ClickHouse cluster.
   */
  compilerDriver(): PlanDemandDriver {
    const { cluster } = deriveClickHouseConnection(this.requireDB(), this.portOffset());
    const clusterName = resolveClickHouseClusterName(cluster);
    return {
      ...clickhouseSQLDriver,
      deployment: this.deployment(),
      clusterName: (settings) => clickHouseClusterName(settings, clusterName),
    };
  }

  /** Closes every connection that this instance opened. */
  /**
   * Calls `use` with the coordinator of the project's deployment. The
   * deployment opens on the first call and stays open until {@link close}, so
   * the calls of one command share it.
   */
  async withDeploymentCoordinator<T>(
    use: (coordinator: Coordinator) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    signal.throwIfAborted();
    this.deployment$ ??= this.holdDeployment();
    return use(await withAbort(this.deployment$.coordinator, signal));
  }

  async close(): Promise<void> {
    // The deployment reads through the channels below, so it closes first.
    const deployment = this.deployment$;
    this.deployment$ = null;
    await deployment?.close();
    await Promise.all(this.closers.splice(0).map((close) => close()));
  }

  /** Opens the deployment and keeps it open until the returned `close` runs. */
  private holdDeployment(): { coordinator: Promise<Coordinator>; close: () => Promise<void> } {
    const lifetime = new AbortController();
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: Promise<void> = Promise.resolve();
    const coordinator = new Promise<Coordinator>((resolve, reject) => {
      held = import('../deployment/with_project_deployment.ts')
        .then(({ withProjectDeployment }) =>
          withProjectDeployment(
            { db: this, reads: 'serving', signal: lifetime.signal },
            async (deployment) => {
              resolve(deployment.coordinator);
              await released;
            },
          ),
        )
        .catch(reject);
    });
    // A deployment that fails to open is reported to each caller.
    coordinator.catch(() => {});
    return {
      coordinator,
      close: async () => {
        release();
        lifetime.abort();
        await held;
      },
    };
  }

  /** The deployment name after applying the worktree scope. */
  private deployment(): string {
    return deriveDeploymentName(worktreeScopedConfig(this.project), this.project.worktreeName);
  }

  /** The worktree port offset of the project, which `'auto'` ClickHouse ports add. */
  private portOffset(): number {
    return getWorktreePortOffset(this.project.worktreeName);
  }

  /** Returns the project's database config with its worktree scope applied. */
  private requireDB(): ProjectClickHouseConfig {
    const { db } = worktreeScopedConfig(this.project);
    if (!db) {
      throw new ProjectDBUnavailableError('No ClickHouse backend is configured for this project.');
    }
    return db;
  }

  private async resolveAccess(): Promise<ProjectDBAccess> {
    const db = this.requireDB();
    const user = this.currentUser();
    await withInterruptSignal((signal) =>
      assertClickHouseAccountAccepted(db, this.portOffset(), user, signal),
    );
    return { user };
  }
}

/**
 * Loads the project environment and returns the project's database. The
 * caller closes it.
 */
export async function openProjectDB(options: {
  project: Project;
  logger: Logger;
}): Promise<ProjectDB> {
  await loadProjectEnv(getProjectPaths(options.project));
  return new ProjectDB(options.project, options.logger);
}

/**
 * Loads `.env`, runs `fn` with a {@link ProjectDB}, and closes its connections
 * after `fn` completes.
 */
export async function withProjectDB<T>(
  options: { project: Project; logger: Logger },
  fn: (db: ProjectDB) => Promise<T>,
): Promise<T> {
  const db = await openProjectDB(options);
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}
