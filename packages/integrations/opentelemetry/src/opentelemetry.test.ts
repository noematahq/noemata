import path, { join } from 'node:path';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  makeTestContributeContext,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import { requireDefinition } from '@noemata/integration-sdk/testing';
import { readShippedIntegration } from '@noemata/integration-testing/shipped_manifest.ts';
import definition from './index.ts';

const opentelemetryIntegration = requireDefinition(definition);

describe('opentelemetryIntegration', () => {
  let handle: TestContributeContextHandle;

  beforeEach(() => {
    handle = makeTestContributeContext({ platform: 'linux' });
  });
  afterEach(() => {
    handle.cleanup();
  });

  it('is unavailable without a ClickHouse database', async () => {
    expect(await opentelemetryIntegration.probe(handle.ctx)).toEqual({ available: false });
  });

  it('detects via the project ClickHouse database', async () => {
    const ctx = { ...handle.ctx, database: { clickhouse: { hosts: 'http://ch.example:8123' } } };
    const detection = await opentelemetryIntegration.probe(ctx);

    expect(detection.available).toBe(true);
    expect(detection.meta?.hosts).toBe('http://ch.example:8123');
  });

  it('contributes the @opentelemetry frame pack with views and dashboards', async () => {
    const ctx = { ...handle.ctx, database: { clickhouse: { hosts: 'http://ch.example:8123' } } };
    const detection = await opentelemetryIntegration.probe(ctx);
    const contribution = await opentelemetryIntegration.contribute(detection, handle.ctx);

    const { manifest } = await readShippedIntegration('opentelemetry');
    expect(manifest.frames).toBe('./opentelemetry/frames');
    const dir = path.resolve(import.meta.dirname, '../frames');
    expect(existsSync(join(dir, 'views', 'traces.frame.json'))).toBe(true);
    expect(existsSync(join(dir, 'views', 'combined.frame.json'))).toBe(true);
    expect(existsSync(join(dir, 'badges.templates.json'))).toBe(true);
    expect(existsSync(join(dir, 'index.frame.json'))).toBe(true);
    expect(existsSync(join(dir, 'views', 'extractions.frame.json'))).toBe(true);
    expect(existsSync(join(dir, 'detectors.workflows.json'))).toBe(true);
    expect(contribution.collector?.receivers).toBeUndefined();
  });
});
