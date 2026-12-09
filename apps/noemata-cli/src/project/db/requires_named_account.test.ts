import { expect, it } from 'vitest';
import type { ProjectDBConfig } from '@noemata/project-config/project_config.ts';
import { requiresNamedClickHouseAccount } from './requires_named_account.ts';

const BINARY: ProjectDBConfig = { clickhouse: { binary: {} } };
const EXTERNAL: ProjectDBConfig = { clickhouse: { external: { hosts: 'http://ch.test:8123' } } };

it('requires a username for an external ClickHouse with `fs.remote` only', () => {
  expect({
    externalRemote: requiresNamedClickHouseAccount({ db: EXTERNAL, fs: { remote: {} } }),
    externalLocal: requiresNamedClickHouseAccount({ db: EXTERNAL, fs: { local: {} } }),
    managedRemote: requiresNamedClickHouseAccount({ db: BINARY, fs: { remote: {} } }),
    noFileStore: requiresNamedClickHouseAccount({ db: EXTERNAL }),
  }).toEqual({
    externalRemote: true,
    externalLocal: false,
    managedRemote: false,
    noFileStore: false,
  });
});
