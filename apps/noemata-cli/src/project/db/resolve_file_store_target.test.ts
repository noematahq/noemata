import { describe, expect, it } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectFSConfig } from '@noemata/project-config/fs/fs_config.ts';
import { NoFileStoreError } from './project_file_store_errors.ts';
import { resolveFileStoreTarget } from './resolve_file_store_target.ts';

function config(options: {
  fs?: ProjectFSConfig;
  default_database?: string;
  db?: false;
}): ProjectConfig {
  return {
    ...(options.db === false
      ? {}
      : {
          db: {
            clickhouse: {
              external: {
                hosts: 'http://localhost:8123',
                ...(options.default_database ? { default_database: options.default_database } : {}),
              },
            },
          },
        }),
    ...(options.fs ? { fs: options.fs } : {}),
  };
}

describe('resolveFileStoreTarget — deployment database', () => {
  it('uses the deployment name as the deployment database', () => {
    expect(
      resolveFileStoreTarget(
        {
          ...config({ fs: { remote: {} }, default_database: 'otel' }),
          deployment: { name: 'team' },
        },
        null,
      ),
    ).toMatchObject({ deployment: 'team', clickhouse: { default_database: 'otel' } });
  });

  it('uses the default deployment name when the project sets none', () => {
    expect(resolveFileStoreTarget(config({ fs: { remote: {} } }), null).deployment).toBe('noemata');
  });
});

describe('resolveFileStoreTarget — modes without a file store', () => {
  it('refuses fs.local', () => {
    try {
      resolveFileStoreTarget(config({ fs: { local: {} } }), null);
      expect.unreachable('expected a NoFileStoreError');
    } catch (error) {
      expect(NoFileStoreError.is(error) && error.mode).toBe('local');
    }
  });

  it('resolves fs.remote, whose deployment is in the store', () => {
    expect(resolveFileStoreTarget(config({ fs: { remote: {} } }), null)).toMatchObject({
      deployment: 'noemata',
    });
  });

  it('refuses a project with no fs configured', () => {
    try {
      resolveFileStoreTarget(config({}), null);
      expect.unreachable('expected a NoFileStoreError');
    } catch (error) {
      expect(NoFileStoreError.is(error) && error.mode).toBe('unset');
    }
  });
});
