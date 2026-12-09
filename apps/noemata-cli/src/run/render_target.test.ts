import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { ALL_CATALOG_FILES } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { resolveRenderTarget, type RenderTarget } from './render_target.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noemata-render-target-'));
  await Promise.all([
    put('@frames/hub/index.frame.json', { view: { tables: {} } }),
    put('@frames/hub/index.page.json', {
      title: 'Hub',
      routes: { default: 'overview', children: { overview: section('Overview') } },
      page: { '@block/outlet': {} },
    }),
    put('@frames/bare.frame.json', { view: { tables: {} } }),
  ]);
});
afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

async function put(path: string, value: unknown): Promise<void> {
  await mkdir(join(dir, path, '..'), { recursive: true });
  await writeFile(join(dir, path), JSON.stringify(value));
}

function section(title: string) {
  return { title, '@block/fragment': [] };
}

const resolve = (target: string, page: unknown, credentials: CredentialClient | null = null) =>
  resolveRenderTarget({
    target,
    signal: lifetime.signal,
    projectDir: dir,
    cwd: dir,
    overrides: true,
    credentials,
    planner: null,
    dialect: TEST_VIEW_DIALECT,
    override: {
      page: page === undefined ? undefined : JSON.stringify(page),
      sql: undefined,
      expr: undefined,
    },
  });

/** Serializes the resolved route, override location, validation paths, and section. */
async function serialize(target: RenderTarget) {
  const { host, section: shown } = await target.store.resolveRouteDescent(target.routeId);
  return {
    routeId: target.routeId,
    carried:
      target.carried === null
        ? null
        : 'overlay' in target.carried
          ? `overlay ${target.carried.overlay.path}`
          : `virtual ${target.carried.virtual.path}`,
    gatedPaths: target.gatedPaths,
    page: host.pagePath,
    section: shown?.key ?? null,
  };
}

describe('resolveRenderTarget', () => {
  it('reuses the project store when no override is given', async () => {
    expect(await serialize(await resolve('hub', undefined))).toEqual({
      routeId: 'hub',
      carried: null,
      gatedPaths: ['@frames/hub/index.page.json', '@frames/hub/index.frame.json'],
      page: '@frames/hub/index.page.json',
      section: 'overview',
    });
  });

  it('resolves a section the override adds to a page', async () => {
    const override = {
      page: { '@block/outlet': {} },
      routes: { children: { cpu: section('CPU') } },
    };
    expect(await serialize(await resolve('hub/cpu', override))).toEqual({
      routeId: 'hub/cpu',
      carried: 'overlay @frames/hub/index.page.overrides.json',
      gatedPaths: ['@frames/hub/index.page.json', '@frames/hub/index.frame.json'],
      page: '@frames/hub/index.page.json',
      section: 'cpu',
    });
  });

  it('resolves a section the override gives a frame with no page', async () => {
    const override = {
      page: { '@block/outlet': {} },
      routes: { children: { cpu: section('CPU') } },
    };
    expect(await serialize(await resolve('bare/cpu', override))).toEqual({
      routeId: 'bare/cpu',
      carried: 'virtual @frames/bare.page.json',
      gatedPaths: ['@frames/bare.page.json', '@frames/bare.frame.json'],
      page: '@frames/bare.page.json',
      section: 'cpu',
    });
  });

  it('rejects a section that neither the page nor the override declares', async () => {
    await expect(resolve('hub/cpu', { '@block/fragment': [] })).rejects.toThrow(
      /No frame or page with id "hub\/cpu"/,
    );
  });

  it('reads credential statuses through the given reader, with and without an override', async () => {
    await put('@frames/slack.secret.json', { source: { managed: { revision: 'r1' } } });
    const credentials = statusCredentialClient(async (references) =>
      references.map(() => 'available'),
    );
    const statuses = await Promise.all(
      [undefined, { '@block/fragment': [] }].map(async (page) => {
        const { store } = await resolve('hub', page, credentials);
        const { entries } = await store.listSecrets(ALL_CATALOG_FILES, lifetime.signal);
        return entries.map((entry) => [entry.path, entry.status]);
      }),
    );
    expect(statuses).toEqual([
      [['@frames/slack.secret.json', 'available']],
      [['@frames/slack.secret.json', 'available']],
    ]);
  });
});
