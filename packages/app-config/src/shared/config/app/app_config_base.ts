import { INSTANCE_ID_PATTERN } from '@noemata/workspace/instance_identity.ts';
import { ts } from '@noemata/tinyschema';
import { telemetryConfigSchema, type TelemetryConfig } from '@noemata/telemetry';
import { secretsConfigSchema, type SecretsConfig } from './secrets_config.ts';
import { coordinationConfigSchema, type CoordinationConfig } from './coordination_config.ts';
import { workflowsConfigSchema, type WorkflowsConfig } from './workflows_config.ts';
import { dataConfigSchema, type DataConfig } from './data_config.ts';
import { deploymentConfigSchema, type DeploymentConfig } from './deployment_config.ts';
import { encryptionConfigSchema, type EncryptionConfig } from './encryption_config.ts';
import { fsConfigSchema, type FSConfig } from './fs_config.ts';
import { workersConfigSchema, type WorkersConfig } from './workers_config.ts';
import { sharedMemoryConfigSchema, type SharedMemoryConfig } from './shared_memory_config.ts';
import { shutdownConfigSchema, type ShutdownConfig } from './shutdown_config.ts';

/**
 * Process-wide settings shared across all tenancy modes.
 *
 * These apply regardless of whether a deployment is single-tenant
 * or multi-tenant, and are not scoped to any individual tenant.
 */
export interface AppConfigBase {
  /** CLI-managed installation identity. Server startup rejects null; uninitialized config defaults to null. */
  instance_id: string | null;
  /** The deployment this instance reads and writes. */
  deployment: DeploymentConfig;
  /** Local disk directory used for cached or persisted application data. */
  data: DataConfig;
  /** Telemetry (logs, metrics, traces) configuration. */
  telemetry: TelemetryConfig;
  /** Server and managed credential encryption settings. */
  encryption: EncryptionConfig;
  /** Explicit host grants for secret resolution. */
  secrets: SecretsConfig;
  /** Filestore storage strategy (where committed file data lives). */
  fs: FSConfig;
  /** Cross-process coordination backend (claims, leases, create-only writes). */
  coordination: CoordinationConfig;
  /** Workflow storage retention. */
  workflows: WorkflowsConfig;
  /** Server and browser pools; disabled workers execute on their respective main threads. */
  workers: WorkersConfig;
  /** Shared memory for SQL worker tables. */
  shared_memory: SharedMemoryConfig;
  /** How the server drains after SIGTERM or SIGINT. */
  shutdown: ShutdownConfig;
}

export const appConfigSchemaBase = {
  instance_id: ts.oneOf([ts.string({ pattern: INSTANCE_ID_PATTERN }), ts.null()]),
  deployment: deploymentConfigSchema,
  data: dataConfigSchema,
  telemetry: telemetryConfigSchema,
  encryption: encryptionConfigSchema,
  secrets: secretsConfigSchema,
  fs: fsConfigSchema,
  coordination: coordinationConfigSchema,
  workflows: workflowsConfigSchema,
  workers: workersConfigSchema,
  shared_memory: sharedMemoryConfigSchema,
  shutdown: shutdownConfigSchema,
};
