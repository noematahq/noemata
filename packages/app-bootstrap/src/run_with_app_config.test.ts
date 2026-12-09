import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

it('loads project config, applies logging flags and emits readiness', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'app-bootstrap-test-'));
  const project = path.join(root, 'project');
  try {
    await fs.mkdir(path.join(project, 'config/server'), { recursive: true });
    await fs.writeFile(
      path.join(project, 'config/server/server.yml'),
      'api:\n  server:\n    port: 10123\ntelemetry:\n  enabled: false\n  environment: bootstrap-test\n',
    );
    const source = `
      import { runWithAppConfig } from ${JSON.stringify(import.meta.resolve('./run_with_app_config.ts'))};
      import { signalReady } from ${JSON.stringify(import.meta.resolve('./ready_signal.ts'))};
      await runWithAppConfig(async ({ config }) => {
        process.stdout.write('configuration:' + JSON.stringify({
          port: config.api.server.port,
          level: config.telemetry.logging.level,
          environment: config.telemetry.environment,
        }) + '\\n');
        signalReady();
      }, { options: {}, telemetry: { serviceName: 'noemata-test', trace: 'new' } });
    `;
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', source, '--', 'placeholder', '--debug'],
      {
        env: {
          ...process.env,
          NOEMATA_ROOT_DIR: root,
          NOEMATA_PROJECT_DIR: project,
          NOEMATA_TELEMETRY_ENABLED: 'false',
          NOEMATA_TELEMETRY_ENVIRONMENT: 'bootstrap-test',
        },
      },
    );
    expect(
      stdout
        .split('\n')
        .filter((line) => line.startsWith('configuration:') || line === '[noemata:ready]'),
    ).toEqual([
      'configuration:{"port":10123,"level":"debug","environment":"bootstrap-test"}',
      '[noemata:ready]',
    ]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
