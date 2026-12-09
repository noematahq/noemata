import { createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import type { APIContext } from '../context/api_context.ts';

/**
 * Returns a stable key for the file cache partition of a workspace. User
 * credentials and query settings are not part of the key. A draft on disk is
 * partitioned by the project directory, and a draft in the file store by the
 * ClickHouse host and deployment name.
 */
export function fileCacheScope(
  context: Pick<APIContext, 'tenantId' | 'namespaceId' | 'projectDir'> & {
    config: Pick<APIContext['config'], 'encryption' | 'fs' | 'db' | 'deployment'>;
  },
): string {
  const { fs, db, deployment } = context.config;
  const storage =
    'remote' in fs && !draftsOnDisk(fs)
      ? ['remote', db.clickhouse.hosts, deployment.name]
      : ['disk', resolve(context.projectDir)];
  return createHmac('sha256', Buffer.from(context.config.encryption.server_key, 'hex'))
    .update(JSON.stringify(['file-cache-v1', context.tenantId, context.namespaceId, storage]))
    .digest('hex');
}
