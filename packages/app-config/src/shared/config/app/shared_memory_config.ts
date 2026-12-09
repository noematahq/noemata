import { ts } from '@noemata/tinyschema';

/**
 * Shared memory that the server uses to pass tables to and from its SQL
 * workers. The server allocates it only while its SQL pool is enabled.
 */
export interface SharedMemoryConfig {
  /** Whether the server uses shared memory for SQL worker tables. The default is `true`. */
  enabled?: boolean;
  /** Total shared memory in MiB: a power of two from 1 to 1024. The default is 64. */
  budget_mb?: number;
}

const sizeMB = ts.number({ minimum: 1, maximum: 1024, multipleOf: 1 });

export const sharedMemoryConfigSchema = ts.exact<SharedMemoryConfig>()(
  ts.object({ enabled: ts.boolean(), budget_mb: sizeMB }, { additionalProperties: false }),
);
