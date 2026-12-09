import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkIntegrationPackage, type CheckReport } from './check.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

const DOCKER_PACKAGE_DIR = path.dirname(
  fileURLToPath(import.meta.resolve('@noemata/integration-docker/package.json')),
);
const SHIPPED_PACKAGE_DIR = path.dirname(
  fileURLToPath(import.meta.resolve('@noemata/integrations/package.json')),
);

/** A frame that imports a view from a shipped pack no project gets without asking for it. */
const FRAME_ON_COLLECTOR = {
  view: { imports: { '@otel_collector/views/logs': { tables: ['logs'] } }, tables: {} },
};

describe('checkIntegrationPackage', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-check-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  async function write(file: string, content: string): Promise<void> {
    await fsp.mkdir(path.join(dir, path.dirname(file)), { recursive: true });
    await fsp.writeFile(path.join(dir, file), content);
  }

  async function writePackage(
    manifest: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await write(
      'package.json',
      JSON.stringify({
        name: '@acme/noemata-demo',
        version: '1.0.0',
        type: 'module',
        peerDependencies: { '@noemata/integration-sdk': '*' },
        noemata: {
          id: 'demo',
          name: 'Demo',
          description: 'A demo',
          category: 'host',
          signals: [],
          compatibility: '*',
          ...manifest,
        },
        ...extra,
      }),
    );
  }

  const messages = (report: CheckReport): string[] =>
    report.problems.map(({ subject, message }) => `${subject}: ${message}`);

  it('passes the published Docker package', async () => {
    const report = await checkIntegrationPackage(DOCKER_PACKAGE_DIR, lifetime.signal);
    expect(messages(report)).toEqual([]);
    expect(report).toMatchObject({
      packageName: '@noemata/integration-docker',
      ids: ['docker'],
    });
  }, 60_000);

  it('reports an id that a shipped integration has', async () => {
    await writePackage({ id: 'clickhouse' });
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      'clickhouse: has the id of an integration Noemata ships; choose another id',
    ]);
  });

  it('reports a directory without a package', async () => {
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      `package.json: ${dir} has no package.json`,
    ]);
  });

  it('reports a manifest error and stops there', async () => {
    await writePackage({ category: 'cloud' });
    const report = await checkIntegrationPackage(dir, lifetime.signal);
    expect(report.packageName).toBeNull();
    expect(messages(report)).toEqual([
      'package.json: @acme/noemata-demo: invalid integration manifest: "category" must be one of coding, databases, host, containers, opentelemetry, noemata',
    ]);
  });

  it('reports version ranges that are malformed or exclude this Noemata', async () => {
    await writePackage(
      { compatibility: 'latest' },
      { peerDependencies: { '@noemata/integration-sdk': '^99' } },
    );
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      'package.json: "compatibility" latest is not a semver range',
      expect.stringContaining(
        'package.json: @acme/noemata-demo@1.0.0 needs @noemata/integration-sdk ^99',
      ),
    ]);
  });

  it('reports every problem of an entry, a skill pack, and a settings schema together', async () => {
    await writePackage(
      { skills: './skills', settings: './settings.schema.json' },
      { exports: './index.js', peerDependencies: undefined },
    );
    await write('index.js', 'export default 42;\n');
    await write('skills/docker-tips/SKILL.md', '# tips\n');
    await write('settings.schema.json', '{ "type": "string" }');
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      'package.json: has an entry module but declares no @noemata/integration-sdk peer dependency',
      'demo: ./index.js does not default-export an integration definition',
      'demo: skill "docker-tips" must start with "noemata-"',
      'demo: settings schema ./settings.schema.json must be a JSON Schema with "type": "object"',
    ]);
  });

  it('reports an entry module that fails to import and assets that are missing', async () => {
    await writePackage(
      { frames: './frames', skills: './skills', settings: './settings.schema.json' },
      { exports: './index.js' },
    );
    await write('index.js', "throw new Error('boom');\n");
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      'demo: entry module ./index.js failed to import: boom',
      'demo: skills directory ./skills does not exist',
      'demo: settings schema ./settings.schema.json does not exist',
      'demo: frames directory ./frames does not exist',
    ]);
  });

  it('reports a requirement that nothing shipped or in the package provides', async () => {
    await writePackage({ requires: ['otel_colector'] });
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      'demo: requires "otel_colector", which is neither shipped with Noemata nor provided by this package',
    ]);
  });

  it('passes the package Noemata ships, installing each of its packs once', async () => {
    const report = await checkIntegrationPackage(SHIPPED_PACKAGE_DIR, lifetime.signal);
    expect(messages(report)).toEqual([]);
    expect(report.ids).toContain('noemata');
  }, 120_000);

  it('validates the frame pack beside the shipped packs it requires', async () => {
    await writePackage({ frames: './frames', requires: ['otel_collector'] });
    await write('frames/collector.frame.json', JSON.stringify(FRAME_ON_COLLECTOR));
    const report = await checkIntegrationPackage(dir, lifetime.signal);
    expect(messages(report)).toEqual([]);
    expect(report.ids).toEqual(['demo']);
  }, 60_000);

  it('reports a frame that references a pack the package does not require', async () => {
    await writePackage({ frames: './frames' });
    await write('frames/collector.frame.json', JSON.stringify(FRAME_ON_COLLECTOR));
    expect(messages(await checkIntegrationPackage(dir, lifetime.signal))).toEqual([
      'demo/collector: Frame "@otel_collector/views/logs" not found',
    ]);
  }, 60_000);
});
