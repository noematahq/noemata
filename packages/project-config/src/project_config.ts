import {
  coordinationConfigSchema,
  type CoordinationConfig,
} from '@noemata/app-config/config/app/coordination_config.ts';
import { ts, type Schema } from '@noemata/tinyschema';
import {
  telemetryConfigSchema,
  type TelemetryConfig,
} from '@noemata/telemetry/config/telemetry_config.ts';
import { workersConfigSchema } from '@noemata/app-config/config/app/workers_config.ts';
import { sharedMemoryConfigSchema } from '@noemata/app-config/config/app/shared_memory_config.ts';
import { shutdownConfigSchema } from '@noemata/app-config/config/app/shutdown_config.ts';
import type { AppConfigBase } from '@noemata/app-config/config/app/app_config_base.ts';
import {
  DEPLOYMENT_NAME_PATTERN,
  type DeploymentConfig,
} from '@noemata/app-config/config/app/deployment_config.ts';
import {
  workflowsConfigSchema,
  type WorkflowsConfig,
} from '@noemata/app-config/config/app/workflows_config.ts';
import { projectAPIConfigSchema, type ProjectAPIConfig } from './api/api_config.ts';
import { projectAgentsConfigSchema, type ProjectAgentsConfig } from './agents/agents_config.ts';
import { projectAppConfigSchema, type ProjectAppConfig } from './app/app_config.ts';
import { projectCollectConfigSchema, type ProjectCollectConfig } from './collect/collect_config.ts';
import {
  projectClickHouseConfigSchema,
  type ProjectClickHouseConfig,
} from './db/db_clickhouse_config.ts';
import { projectFSConfigSchema, type ProjectFSConfig } from './fs/fs_config.ts';
import type { ProjectLocalConfig } from './local/project_local_config.ts';
import {
  projectIntegrationsConfigSchema,
  type ProjectIntegrationsConfig,
} from './integrations/integrations_config.ts';

export type ProjectDBConfig = ProjectClickHouseConfig;

const projectDBConfigSchema = ts.exact<ProjectDBConfig>()(
  ts.def('ProjectDBConfig', projectClickHouseConfigSchema),
);

/** Authored settings; omitted values remain unset until runtime resolution. */
export interface ProjectConfig {
  /** Editor schema reference; runtime parsing strips it and host adapters control persistence. */
  $schema?: string;
  /**
   * Deployment the project reads and writes. `name` selects its ClickHouse
   * database. `worktree: {}` derives its name from host worktree context. The default is `noemata`.
   */
  deployment?: Partial<DeploymentConfig> | { worktree: {} };
  db?: ProjectDBConfig;
  api?: ProjectAPIConfig;
  /** Overrides the default Keeper or project-local coordination backend. */
  coordination?: CoordinationConfig;
  app?: ProjectAppConfig;
  collect?: ProjectCollectConfig;
  /** The integrations the project installs and enables; see {@link ProjectIntegrationsConfig}. */
  integrations?: ProjectIntegrationsConfig;
  fs?: ProjectFSConfig;
  agents?: ProjectAgentsConfig;
  /**
   * Whether `noemata init` and `noemata config` add the project to
   * `~/.noemata/registry.json`. Defaults to `true`.
   */
  register?: boolean;
  /** Workflow scheduling and storage policy, materialized into the server config verbatim. */
  workflows?: WorkflowsConfig;
  /** Process-wide worker configuration, copied into the server config. */
  workers?: AppConfigBase['workers'];
  /** Shared memory for server SQL worker tables, copied into the server config. */
  shared_memory?: AppConfigBase['shared_memory'];
  /** How the server drains after SIGTERM or SIGINT, copied into the server config. */
  shutdown?: AppConfigBase['shutdown'];
  /**
   * Project-authored telemetry. `service_version` is CLI-stamped and
   * `collector.hosts` falls back to `collect.collector` when not set here.
   */
  telemetry?: TelemetryConfig;
}

/** Authored fields reused when runtime schemas replace resolved sections. */
export const projectConfigProperties: {
  [Key in keyof ProjectConfig]-?: Schema<NonNullable<ProjectConfig[Key]>>;
} = {
  $schema: ts.string(),
  deployment: ts.oneOf([
    ts.object(
      { name: ts.string({ pattern: DEPLOYMENT_NAME_PATTERN }) },
      { additionalProperties: false },
    ),
    ts.robject(
      { worktree: ts.robject({}, { additionalProperties: false }) },
      { additionalProperties: false },
    ),
  ]),
  db: projectDBConfigSchema,
  api: projectAPIConfigSchema,
  coordination: coordinationConfigSchema,
  app: projectAppConfigSchema,
  collect: projectCollectConfigSchema,
  integrations: projectIntegrationsConfigSchema,
  fs: projectFSConfigSchema,
  agents: projectAgentsConfigSchema,
  register: ts.boolean(),
  workflows: workflowsConfigSchema,
  workers: workersConfigSchema,
  shared_memory: sharedMemoryConfigSchema,
  shutdown: shutdownConfigSchema,
  telemetry: telemetryConfigSchema,
};

export const projectConfigSchema = ts.exact<ProjectConfig>()(
  ts.def('ProjectConfig', ts.object(projectConfigProperties, { additionalProperties: false })),
);

export interface Project {
  /** Display name (defaults to the basename of {@link dir}). */
  name: string;
  /** Absolute path to the directory containing `noemata.json`. */
  dir: string;
  config: ProjectConfig;
  /**
   * Settings of this machine from `noemata.local.json`; empty when the project
   * has no such file. Kept apart from {@link config} so that a command writing
   * `noemata.json` cannot copy a machine's settings into it.
   */
  local: ProjectLocalConfig;
  /**
   * Git's name for the linked worktree that contains {@link dir}; `null` in
   * the main working tree and outside a Git repository. The offset of `'auto'`
   * ports and the database of `deployment.worktree` derive from it.
   */
  worktreeName: string | null;
}
