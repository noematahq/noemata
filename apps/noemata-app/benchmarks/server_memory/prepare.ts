import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { defaultAppSingleTenantConfig } from '@noemata/app-config/defaults.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { withHash } from '@noemata/cwd/file_system';
import { createDBChannels } from '@noemata/deployment/client/create_db_channels.ts';
import { openStandingDeployment } from '@noemata/deployment/storage/open_standing_deployment.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';

const [directory, packs, mode] = process.argv.slice(2);
assert(
  directory && packs && ['idle', 'pages', 'catalog', 'workflow', 'workflow-inline'].includes(mode!),
);
const projectDir = resolve(directory);
await mkdir(join(projectDir, 'config/server'), { recursive: true });
const config: SingleTenantAppConfig = {
  ...defaultAppSingleTenantConfig,
  instance_id: 'memory-benchmark',
  deployment: { name: 'memory_benchmark' },
  data: { dir: join(projectDir, '.data') },
  coordination: { local: { path: join(projectDir, '.data/coordination') } },
  fs: { local: {} },
  db: {
    clickhouse: {
      hosts: 'http://noemata-memory-ch:8123',
      default_database: 'default',
      instance_identity: { basic: { username: 'default', password: '' } },
    },
  },
  encryption: { server_key: randomBytes(32).toString('hex'), credential_key: null },
  api: {
    ...defaultAppSingleTenantConfig.api,
    authentication: 'none',
    server: { enabled: true, hostname: '0.0.0.0', port: 3210 },
  },
  workflows: { enabled: !['idle', 'pages'].includes(mode!), selection: 'non_local' },
  workers: mode === 'workflow-inline' ? { server: { enabled: false } } : {},
  telemetry: {
    enabled: true,
    collector: { hosts: 'http://host.docker.internal:14363', protocol: 'http/json' },
  },
};
const files = JSON.parse(await readFile(packs, 'utf8')) as Record<string, string>;
let workflows = 0;
let enabled = 0;
for (const [path, text] of Object.entries(files)) {
  if (path.endsWith('.workflows.json')) {
    const document = JSON.parse(text) as WorkflowsFileDefinition;
    for (const [name, definition] of Object.entries(document.workflows)) {
      workflows++;
      definition.enabled =
        mode!.startsWith('workflow') &&
        path === '@frames/@opentelemetry/detectors.workflows.json' &&
        name === 'service_error_rate';
      if (definition.enabled) {
        enabled++;
      }
    }
    files[path] = JSON.stringify(document);
  }
}
const lifetime = new AbortController();
const logger = new ServerLoggerProvider({ level: 'error' }).get();
const channels = createDBChannels({ config, logger });
try {
  const { history } = await openStandingDeployment({
    config,
    channels,
    projectDir,
    signal: lifetime.signal,
  });
  await history.publish(
    new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: Object.entries(files).map(([path, text]) =>
        withHash({ path, contents: { string: text } }),
      ),
      author: { name: 'Memory benchmark' },
      message: 'Synthetic benchmark deployment',
      noemataVersion: null,
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    }),
    lifetime.signal,
  );
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(projectDir, path)), { recursive: true });
      await writeFile(join(projectDir, path), text);
    }),
  );
  await writeFile(join(projectDir, 'config/server/server.yml'), JSON.stringify(config));
  await writeFile(
    join(projectDir, 'fixture.json'),
    JSON.stringify({ files: Object.keys(files).length, workflows, enabled, mode }),
  );
} finally {
  lifetime.abort();
  await channels.close();
}
