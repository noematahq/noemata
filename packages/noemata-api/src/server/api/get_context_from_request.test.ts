import { describe, expect, it } from 'vitest';
import { getContextFromRequest } from './get_context_from_request.ts';

function createConfig(hostname = 'app.local') {
  return {
    hostname,
    port: 6501,
  };
}

describe('getContextFromRequest', () => {
  it('prepends tenant from host header when missing /t/', () => {
    const config = createConfig('app.local');

    const result = getContextFromRequest({
      req: {
        url: '/foo/bar',
        headers: { host: 'tenant.example.com:8080' },
      },
      config,
    });

    expect(result.path).toBe('/t/tenant.example.com/n/default/foo/bar');
    expect(result.tenantId).toBe('tenant.example.com');
    expect(result.namespaceId).toBe('default');
  });

  it('maps config hostname to default when host matches', () => {
    const config = createConfig('app.local');

    const result = getContextFromRequest({
      req: {
        url: '/foo?x=1',
        headers: { host: 'app.local:6501' },
      },
      config,
    });

    expect(result.path).toBe('/t/default/n/default/foo?x=1');
    expect(result.tenantId).toBe('default');
    expect(result.namespaceId).toBe('default');
  });

  it('uses config hostname when host header is missing', () => {
    const config = createConfig('app.local');

    const result = getContextFromRequest({
      req: {
        url: '/foo',
        headers: {},
      },
      config,
    });

    expect(result.path).toBe('/t/default/n/default/foo');
    expect(result.tenantId).toBe('default');
    expect(result.namespaceId).toBe('default');
  });

  it('does not override existing /t/ and inserts namespace', () => {
    const config = createConfig('app.local');

    const result = getContextFromRequest({
      req: {
        url: '/t/explicit/foo',
        headers: { host: 'other.local:8000' },
      },
      config,
    });

    expect(result.path).toBe('/t/explicit/n/default/foo');
    expect(result.tenantId).toBe('explicit');
    expect(result.namespaceId).toBe('default');
  });

  it('keeps namespace when present', () => {
    const config = createConfig('app.local');

    const result = getContextFromRequest({
      req: {
        url: '/t/explicit/n/custom/foo?y=2',
        headers: { host: 'other.local:8000' },
      },
      config,
    });

    expect(result.path).toBe('/t/explicit/n/custom/foo?y=2');
    expect(result.tenantId).toBe('explicit');
    expect(result.namespaceId).toBe('custom');
  });

  it('adds default namespace when /n is missing a namespace id', () => {
    const config = createConfig('app.local');

    const result = getContextFromRequest({
      req: {
        url: '/t/explicit/n',
        headers: {},
      },
      config,
    });

    expect(result.path).toBe('/t/explicit/n/default');
    expect(result.tenantId).toBe('explicit');
    expect(result.namespaceId).toBe('default');
  });
});
