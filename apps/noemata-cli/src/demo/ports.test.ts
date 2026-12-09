import { describe, expect, it } from 'vitest';
import { DEMO_BASE_PORTS, demoHostPorts, findFreeDemoPorts } from './ports.ts';

const allFree = async () => true;

describe('findFreeDemoPorts', () => {
  it('keeps free preferred ports, else uses the base ports', async () => {
    const preferred = { shop: 18157, clickhouse: { http: 18200, native: 19077 } };
    expect(await findFreeDemoPorts(preferred, true, new Set(), allFree)).toEqual(preferred);
    expect(await findFreeDemoPorts(null, true, new Set(), allFree)).toEqual(DEMO_BASE_PORTS);
  });

  it('shifts past ports in use and ports another demo cluster publishes', async () => {
    const busy = new Set([18123]);
    const reserved = new Set([19001]);
    expect(await findFreeDemoPorts(null, true, reserved, async (port) => !busy.has(port))).toEqual({
      shop: 18082,
      clickhouse: { http: 18125, native: 19002 },
    });
  });

  it('reserves only the shop port for a remote ClickHouse', async () => {
    const inCluster = { shop: 18157, clickhouse: { http: 18200, native: 19077 } };
    expect(await findFreeDemoPorts(inCluster, false, new Set([18123]), allFree)).toEqual({
      shop: 18080,
      clickhouse: null,
    });
    expect(await findFreeDemoPorts(null, false, new Set(), async (port) => port !== 18080)).toEqual(
      { shop: 18081, clickhouse: null },
    );
  });

  it('returns null when no shift fits', async () => {
    expect(await findFreeDemoPorts(null, true, new Set(), async () => false)).toBeNull();
  });

  it('keeps the host band clear of the managed ClickHouse and collector ports', () => {
    for (const port of demoHostPorts(DEMO_BASE_PORTS)) {
      expect(port).toBeGreaterThan(9000 + 64);
    }
  });
});
