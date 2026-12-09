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

const otelCollectorIntegration = requireDefinition(definition);

describe('otelCollectorIntegration', () => {
  let handle: TestContributeContextHandle;

  beforeEach(() => {
    handle = makeTestContributeContext({ platform: 'linux' });
  });
  afterEach(() => {
    handle.cleanup();
  });

  it('is unavailable without a ClickHouse database', async () => {
    expect(await otelCollectorIntegration.probe(handle.ctx)).toEqual({ available: false });
  });

  it('detects via the project ClickHouse database', async () => {
    const ctx = { ...handle.ctx, database: { clickhouse: { hosts: 'http://ch.example:8123' } } };
    const detection = await otelCollectorIntegration.probe(ctx);

    expect(detection.available).toBe(true);
    expect(detection.meta?.hosts).toBe('http://ch.example:8123');
  });

  it('adds the @otel_collector frame pack', async () => {
    const ctx = { ...handle.ctx, database: { clickhouse: { hosts: 'http://ch.example:8123' } } };
    const detection = await otelCollectorIntegration.probe(ctx);
    const contribution = await otelCollectorIntegration.contribute(detection, handle.ctx);

    const { manifest } = await readShippedIntegration('otel_collector');
    expect(manifest.frames).toBe('./otel_collector/frames');
    const dir = path.resolve(import.meta.dirname, '../frames');
    expect(existsSync(join(dir, 'views', 'metrics_sum.frame.json'))).toBe(true);
    expect(existsSync(join(dir, 'views', 'logs.frame.json'))).toBe(true);
    expect(existsSync(join(dir, 'index.frame.json'))).toBe(true);
    expect(contribution.collector?.receivers).toBeUndefined();
    expect(contribution.collector?.pipelines).toBeUndefined();
  });
});
