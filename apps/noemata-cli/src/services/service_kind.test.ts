import { expect, it } from 'vitest';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getManagedServices } from './service_kind.ts';

it('manages the services the project runs itself and skips external ones', () => {
  const project = (config: Project['config']): Project => ({
    name: 'demo',
    dir: '/tmp/demo',
    config,
    local: {},
    worktreeName: null,
  });
  expect({
    managed: getManagedServices(
      project({
        db: { clickhouse: { binary: {} } },
        collect: { collector: { binary: {} } },
        app: { local: { port: 'auto', tls: 'none' } },
        fs: { remote: { disk: true } },
      }),
    ),
    external: getManagedServices(
      project({
        db: { clickhouse: { external: { hosts: 'http://ch:8123' } } },
        collect: { collector: { external: { hosts: 'http://otel:4318' } } },
        app: { local: { port: 'auto', tls: 'none' } },
      }),
    ),
  }).toEqual({ managed: ['clickhouse', 'collector', 'noemata'], external: ['noemata'] });
});
