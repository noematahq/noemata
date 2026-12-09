import { stringify } from 'yaml';
import { expect, it } from 'vitest';
import { readManifest } from '@noemata/demo/manifests.ts';
import { spanCopyViewStatements } from './demo_clickhouse.ts';

it('recreates the in-cluster span-copy view in the demo database', async () => {
  const manifest = (await readManifest('base/clickhouse.yaml'))
    .map((object) => stringify(object))
    .join('---\n');
  const [drop, create] = spanCopyViewStatements(manifest, 'noemata_demo_0a1b2c3d');
  expect(drop).toBe('DROP VIEW IF EXISTS `noemata_demo_0a1b2c3d`.span_log_to_otel_traces');
  expect(create).toMatch(
    /^CREATE MATERIALIZED VIEW IF NOT EXISTS `noemata_demo_0a1b2c3d`\.span_log_to_otel_traces\s+TO `noemata_demo_0a1b2c3d`\.otel_traces AS\s+SELECT/,
  );
  expect(create).toContain('FROM system.opentelemetry_span_log');
  expect(create).not.toContain('default.');
});

it('throws when the platform manifest has no span-copy view', () => {
  expect(() => spanCopyViewStatements('', 'noemata_demo_0a1b2c3d')).toThrow(
    /no system.span_log_to_otel_traces view/,
  );
});
