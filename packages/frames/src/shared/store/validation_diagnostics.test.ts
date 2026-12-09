import { describe, expect, it } from 'vitest';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { serializeDiagnostics } from '../testing/serialize_diagnostics.ts';

const text = (value: unknown) => JSON.stringify(value, null, 2);

const missingLink = { '@block/link': { route: { route: 'missing', text: 'Open' } } };

async function diagnosticsOf(files: Record<string, string>): Promise<string[]> {
  const store = await createMemoryFrameStore(files);
  const { diagnostics } = await store.validateAll();
  return serializeDiagnostics(diagnostics.errors);
}

describe('validateAll diagnostics', () => {
  it('reports frame and page issues with the same id at their source files', async () => {
    expect(
      await diagnosticsOf({
        '@frames/svc.frame.json': text({ view: {} }),
        '@frames/svc.page.json': text({ title: 'Service', page: missingLink }),
      }),
    ).toEqual([
      '@frames/svc.frame.json:2:11 /view Instance does not have required property "tables".',
      '@frames/svc.page.json:5:16 /page/@block~1link/route Link target "missing" does not resolve to a frame',
    ]);
  });

  it('places an issue in the overlay that authored its pointer', async () => {
    expect(
      await diagnosticsOf({
        '@frames/svc.frame.json': text({ view: { tables: {} } }),
        '@frames/svc.page.json': text({ title: 'Service', page: { '@block/text': 'Base' } }),
        '@frames/svc.page.overrides.json': text({ page: missingLink }),
      }),
    ).toEqual([
      '@frames/svc.page.overrides.json:4:16 /page/@block~1link/route Link target "missing" does not resolve to a frame',
    ]);
  });

  it('places a templates file issue in the templates file', async () => {
    expect(
      await diagnosticsOf({
        '@frames/shared.templates.json': text({
          templates: { blocks: { card: { '@block/text': { size: 'huge', text: 'x' } } } },
        }),
      }),
    ).toEqual([
      '@frames/shared.templates.json:5:24 /templates/blocks/card/@block~1text Instance does not match any of ["reference","partial"].',
    ]);
  });

  it('places a missing template file at each reference that names it', async () => {
    expect(
      await diagnosticsOf({
        '@frames/svc.frame.json': text({ view: { tables: {} } }),
        '@frames/svc.page.json': text({
          title: 'Service',
          page: {
            '@block/fragment': [
              { '@block/use': './missing.templates.json#card' },
              { '@block/use': './missing.templates.json#row' },
            ],
          },
        }),
      }),
    ).toEqual([
      '@frames/svc.page.json:5:7 /page/@block~1fragment/0 References missing template file "@frames/missing.templates.json"',
      '@frames/svc.page.json:8:7 /page/@block~1fragment/1 References missing template file "@frames/missing.templates.json"',
    ]);
  });

  it('places a transitive missing frame at the import that names it, once', async () => {
    expect(
      await diagnosticsOf({
        '@frames/root.frame.json': text({
          view: { imports: { middle: { tables: [] } }, tables: {} },
        }),
        '@frames/middle.frame.json': text({
          view: { imports: { gone: { tables: [] } }, tables: {} },
        }),
      }),
    ).toEqual(['@frames/middle.frame.json:4:15 /view/imports/gone Frame "gone" not found']);
  });

  it('places an error without a pointer in the frame file, also when a page has the same id', async () => {
    expect(
      await diagnosticsOf({
        '@frames/a.frame.json': text({
          view: { imports: { 'b.local': { tables: [] } }, tables: {} },
        }),
        '@frames/a.page.json': text({ title: 'A', page: { '@block/text': 'A' } }),
        '@frames/b.local/index.frame.json': text({ view: { tables: {} } }),
      }),
    ).toEqual([
      '@frames/a.frame.json:1:1 - Shared definition "@frames/a.frame.json" references machine-local dependency "b.local"',
    ]);
  });

  it('places an import cycle at the imports of each frame on it', async () => {
    expect(
      await diagnosticsOf({
        '@frames/a.frame.json': text({ view: { imports: { b: { tables: [] } }, tables: {} } }),
        '@frames/b.frame.json': text({ view: { imports: { a: { tables: [] } }, tables: {} } }),
      }),
    ).toEqual([
      '@frames/a.frame.json:4:12 /view/imports/b Imported view "b" does not build: Cyclic frame reference for "a" via b -> a -> b',
      '@frames/b.frame.json:4:12 /view/imports/a Cyclic frame reference for "a" via b -> a -> b',
    ]);
  });

  it('places a resources entry error at the entry field that holds it', async () => {
    expect(
      await diagnosticsOf({
        '@frames/metrics/index.frame.json': text({ view: { tables: { sums: { table: {} } } } }),
        '@frames/metrics/acceleration.resources.json': text({
          resources: {
            service: { enabled: true, column: { table: 'missing', expression: 'ServiceName' } },
          },
        }),
      }),
    ).toEqual([
      '@frames/metrics/acceleration.resources.json:6:18 /resources/service/column/table Resource "service": the view of the hosting frame "metrics" has no table "missing". Its tables are sums.',
    ]);
  });
});
