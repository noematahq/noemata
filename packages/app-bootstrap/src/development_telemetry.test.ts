import { expect, it } from 'vitest';
import { resolveServerTelemetryConfig } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import { developmentTelemetryDefaults } from './development_telemetry.ts';

it('defaults resource identity for source worktrees, main checkouts, and published processes', () => {
  expect([
    developmentTelemetryDefaults({ rootDir: '/repo', worktreeName: 'checkout1', portOffset: 17 }),
    developmentTelemetryDefaults({ rootDir: '/repo', worktreeName: null, portOffset: 0 }),
    developmentTelemetryDefaults(null),
  ]).toEqual([
    { environment: 'development', attributes: { 'noemata.worktree.name': 'checkout1' } },
    { environment: 'development', attributes: {} },
    { environment: 'production', attributes: {} },
  ]);
});

it('lets files and environment override derived defaults without losing unrelated attributes', () => {
  const defaults = developmentTelemetryDefaults({
    rootDir: '/repo',
    worktreeName: 'checkout1',
    portOffset: 17,
  });
  const fileConfigs = [
    { telemetry: { environment: 'demo', attributes: { 'custom.label': 'demo' } } },
  ];
  const fromFiles = resolveServerTelemetryConfig({ defaults, fileConfigs, env: {} });
  const fromEnv = resolveServerTelemetryConfig({
    defaults,
    fileConfigs,
    env: {
      telemetry: { environment: 'staging', attributes: { 'noemata.worktree.name': 'override' } },
    },
  });
  expect(
    [fromFiles, fromEnv].map(({ environment, attributes }) => ({ environment, attributes })),
  ).toEqual([
    {
      environment: 'demo',
      attributes: { 'noemata.worktree.name': 'checkout1', 'custom.label': 'demo' },
    },
    {
      environment: 'staging',
      attributes: { 'noemata.worktree.name': 'override', 'custom.label': 'demo' },
    },
  ]);
});
