import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { specWhere } from '../testing/compile_view.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';

const CONTAINERS = {
  view: {
    tables: { containers: { table: { from: 'otel_metrics_gauge', timestamp: 'TimeUnix' } } },
  },
};

describe('FrameStore with relative frame ids', () => {
  it('loads a relative import, merges an override written with the same key, and validates links', async () => {
    const fixture = await createFrameFixture({
      '@frames/docker/views/containers.frame.json': CONTAINERS,
      '@frames/docker/index.frame.json': {
        view: { imports: { './views/containers': { tables: ['containers'] } }, tables: {} },
      },
      '@frames/docker/index.frame.overrides.json': {
        view: { imports: { './views/containers': { where: "ContainerName != ''" } } },
      },
      '@frames/docker/index.page.json': {
        title: 'Docker',
        page: {
          '@block/column': [
            {
              '@block/link': {
                route: {
                  route: './containers/{ContainerName}',
                  params: { ContainerName: 'web' },
                  text: 'web',
                },
              },
            },
            { '@block/link': { route: { route: './missing', text: 'missing' } } },
            { '@block/link': { route: { route: '../../outside', text: 'outside' } } },
          ],
        },
      },
      '@frames/docker/containers/{ContainerName}/index.frame.json': {
        scope: { params: { ContainerName: 'ContainerName' } },
        view: { imports: { '../../views/containers': { tables: ['containers'] } }, tables: {} },
      },
    });
    const store = fixture.store();

    const hub = await store.resolveView('docker');
    const container = await store.resolveView('docker/containers/{ContainerName}');
    const where = ({ parameterized }: typeof hub.page.invocation): string | null => {
      const where = specWhere(parameterized, 'containers', clickhouseDialect);
      return where === undefined ? null : clickhouseDialect.render(where).sql;
    };
    expect({
      hub: where(hub.page.invocation),
      container: where(container.page.invocation),
    }).toEqual({
      hub: "ContainerName != ''",
      container: 'ContainerName = {ContainerName:String}',
    });

    const { diagnostics } = await store.validateAll();
    expect(serializeDiagnosticsById(diagnostics.errors)).toEqual({
      docker: [
        '/page/@block~1column/1/@block~1link/route Link target "docker/missing" does not resolve to a frame',
        '/page/@block~1column/2/@block~1link/route Link target "../../outside" does not resolve to a frame',
        '/page/@block~1column/2/@block~1link/route/route "../../outside" leaves @frames/.',
      ],
    });
  });

  it('reports an issue of an overlaid page and frame until the overlay replaces the value', async () => {
    const section = (route: string) => ({
      title: 'Section',
      '@block/link': { route: { route, text: 'link' } },
    });
    const files = {
      '@frames/docker/views/containers.frame.json': CONTAINERS,
      '@frames/docker/index.frame.json': {
        view: { imports: { '../../outside': { tables: ['containers'] } }, tables: {} },
      },
      '@frames/docker/index.page.json': {
        title: 'Docker',
        page: { '@block/outlet': {} },
        routes: { children: { outside: section('../../outside'), other: section('.') } },
      },
    };
    const errorsWith = async (overlays: Record<string, unknown>) => {
      const fixture = await createFrameFixture({ ...files, ...overlays });
      const { diagnostics } = await fixture.store().validateAll();
      return (serializeDiagnosticsById(diagnostics.errors).docker ?? []).filter((line) =>
        line.endsWith('leaves @frames/.'),
      );
    };
    const frameIssue = '/view/imports/..~1..~1outside "../../outside" leaves @frames/.';
    const pageIssue =
      '/routes/children/outside/@block~1link/route/route "../../outside" leaves @frames/.';

    expect({
      none: await errorsWith({}),
      untouched: await errorsWith({
        '@frames/docker/index.frame.overrides.json': { scope: { where: "ContainerName != ''" } },
        '@frames/docker/index.page.overrides.json': {
          routes: { children: { other: section('./views') } },
        },
      }),
      replaced: await errorsWith({
        '@frames/docker/index.page.overrides.json': {
          routes: { children: { outside: section('.') } },
        },
      }),
    }).toEqual({
      none: [frameIssue, pageIssue],
      untouched: [frameIssue, pageIssue],
      replaced: [frameIssue],
    });
  });
});
