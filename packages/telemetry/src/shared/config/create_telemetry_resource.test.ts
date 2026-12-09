import { describe, expect, it } from 'vitest';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_INSTANCE_ID,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { ATTR_NOEMATA_ROLE } from '../semconv.ts';
import { createTelemetryResource } from './create_telemetry_resource.ts';

describe('createTelemetryResource', () => {
  it('provides server defaults', () => {
    const resource = createTelemetryResource('server');
    expect(resource.attributes[ATTR_SERVICE_NAME]).toBe('noemata-server');
    expect(resource.attributes[ATTR_SERVICE_NAMESPACE]).toBe('noemata');
  });

  it('provides browser defaults', () => {
    const resource = createTelemetryResource('browser');
    expect(resource.attributes[ATTR_SERVICE_NAME]).toBe('noemata-client');
    expect(resource.attributes[ATTR_SERVICE_NAMESPACE]).toBe('noemata');
  });

  it('user attributes override defaults', () => {
    const resource = createTelemetryResource('server', {
      [ATTR_SERVICE_NAME]: 'custom-server',
      'deployment.environment.name': 'prod',
    });
    expect(resource.attributes[ATTR_SERVICE_NAME]).toBe('custom-server');
    expect(resource.attributes[ATTR_SERVICE_NAMESPACE]).toBe('noemata');
    expect(resource.attributes['deployment.environment.name']).toBe('prod');
  });

  it('works with empty user attributes', () => {
    const resource = createTelemetryResource('browser', {});
    expect(resource.attributes[ATTR_SERVICE_NAME]).toBe('noemata-client');
  });

  it('stamps a unique service.instance.id per resource', () => {
    const a = createTelemetryResource('server');
    const b = createTelemetryResource('server');
    expect(a.attributes[ATTR_SERVICE_INSTANCE_ID]).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.attributes[ATTR_SERVICE_INSTANCE_ID]).not.toBe(b.attributes[ATTR_SERVICE_INSTANCE_ID]);
  });

  it('emits version and environment from options, user attributes still winning', () => {
    const resource = createTelemetryResource(
      'server',
      { [ATTR_SERVICE_INSTANCE_ID]: 'pinned' },
      { serviceVersion: '1.2.3', environment: 'production' },
    );
    expect(resource.attributes[ATTR_SERVICE_VERSION]).toBe('1.2.3');
    expect(resource.attributes[ATTR_DEPLOYMENT_ENVIRONMENT_NAME]).toBe('production');
    expect(resource.attributes[ATTR_SERVICE_INSTANCE_ID]).toBe('pinned');
  });

  it('emits the role on server resources only', () => {
    const server = createTelemetryResource('server', {}, { role: 'runner' });
    const browser = createTelemetryResource('browser', {}, { role: 'runner' });
    expect(server.attributes[ATTR_NOEMATA_ROLE]).toBe('runner');
    expect(browser.attributes[ATTR_NOEMATA_ROLE]).toBeUndefined();
  });
});
