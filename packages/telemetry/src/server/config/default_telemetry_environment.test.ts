import { describe, expect, it } from 'vitest';
import { defaultTelemetryEnvironment } from './default_telemetry_environment.ts';

describe('defaultTelemetryEnvironment', () => {
  it('reports development for a module run from TypeScript source', () => {
    expect(
      defaultTelemetryEnvironment(
        'file:///repo/packages/telemetry/src/server/config/resolve_server_telemetry_config.ts',
      ),
    ).toBe('development');
  });

  it('reports production for the prebuilt server and CLI bundles', () => {
    expect(
      defaultTelemetryEnvironment(
        'file:///opt/noemata/node_modules/noemata/vendor/app/.build/server/start.mjs',
      ),
    ).toBe('production');
    expect(
      defaultTelemetryEnvironment('file:///opt/noemata/node_modules/noemata/dist/main.js'),
    ).toBe('production');
  });
});
