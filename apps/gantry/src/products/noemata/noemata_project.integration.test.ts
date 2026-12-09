import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { buildNoemataProject } from './noemata_project.ts';

const NOEMATA_CLI = path.join(ROOT_DIR, 'apps', 'noemata-cli', 'src', 'main.ts');

/**
 * Installing the integrations of the generated project is the real check on
 * {@link buildNoemataProject}: the CLI validates `noemata.json` against its own
 * schema, so a drifted field fails here rather than mid-bench. It also pins the
 * behaviours `gantry up` depends on: the required integrations alone install
 * the `@opentelemetry` pack, and the scoped flags keep every other write inside
 * the project.
 *
 * Offline: the OpenTelemetry integration detects on the configured `hosts`
 * string without connecting, so no ClickHouse is needed.
 */
describe('gantry project integration install', () => {
  let dir: string;
  let result: { exitCode: number | undefined; stderr: string };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'gantry-project-'));
    const project = buildNoemataProject({
      ch: {
        host: 'ch.example',
        httpPort: 8123,
        nativePort: 9000,
        database: 'default',
        authentication: 'none',
      },
      port: 3999,
    });
    writeFileSync(path.join(dir, 'noemata.json'), `${JSON.stringify(project, null, 2)}\n`);

    const run = await execa(
      'node',
      [
        NOEMATA_CLI,
        'integration',
        'reinstall',
        '--project',
        dir,
        '--no-skills',
        '--no-external-edits',
      ],
      { cwd: ROOT_DIR, reject: false },
    );
    result = { exitCode: run.exitCode, stderr: run.stderr };
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is accepted by the CLI', () => {
    expect(result).toMatchObject({ exitCode: 0 });
  });

  it('installs exactly the required frame packs', () => {
    expect(readdirSync(path.join(dir, '@frames')).sort()).toEqual([
      '+',
      '@clickhouse',
      '@core',
      '@noemata',
      '@opentelemetry',
    ]);
  });

  it('installs the frame the bench renders', () => {
    const hub = path.join(dir, '@frames', '@opentelemetry', 'index.page.json');
    expect(JSON.parse(readFileSync(hub, 'utf8'))).toHaveProperty('page');
  });

  it('installs no skills', () => {
    expect(readdirSync(dir).sort()).toEqual(['.data', '.settings.json', '@frames', 'noemata.json']);
  });
});
