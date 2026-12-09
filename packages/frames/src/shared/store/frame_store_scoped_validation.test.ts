import { expect, it } from 'vitest';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';

it.each([
  { section: 'overview', ok: true },
  { section: 'missing', ok: false },
])('validates a scoped link to an unselected page section: $section', async ({ section, ok }) => {
  const store = await createMemoryFrameStore({
    '@frames/source.frame.json': { view: { tables: {} } },
    '@frames/source.page.json': {
      title: 'Source',
      page: {
        '@block/link': { route: { route: `hub/${section}`, text: 'Open section' } },
      },
    },
    '@frames/hub.frame.json': { view: { tables: {} } },
    '@frames/hub.page.json': {
      title: 'Hub',
      page: { '@block/fragment': null },
      routes: { children: { overview: { title: 'Overview', '@block/fragment': null } } },
    },
    '@frames/unrelated.page.json': '{}',
  });
  const result = await store.validateAll({ only: new Set(['@frames/source.page.json']) });
  expect({
    ok: result.ok,
    matched: result.matched,
    errors: serializeDiagnosticsById(result.diagnostics.errors),
  }).toEqual({
    ok,
    matched: 1,
    errors: ok
      ? {}
      : {
          source: [
            expect.stringContaining('Link target "hub/missing" does not resolve to a frame'),
          ],
        },
  });
});
