import { describe, expect, test } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';

const VIEW: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const cell = (source: unknown): string => ['```block', JSON.stringify(source), '```'].join('\n');

const TEMPLATES = { blocks: { badge: { reference: { '@block/text': 'badge' } } } };

/** The errors `validateAll` reports, by the id of the frame or file. */
async function errorsById(files: Record<string, FrameFixtureFile>) {
  const store = (
    await createFrameFixture({ '@frames/svc/index.frame.json': VIEW, ...files })
  ).store();
  return serializeDiagnosticsById((await store.validateAll()).diagnostics.errors);
}

describe('local template references', () => {
  test('a page reports a local use of a template it does not declare, in JSON and Markdown', async () => {
    expect(
      await errorsById({
        '@frames/svc/index.page.json': {
          title: 'Service',
          page: { '@block/fragment': null },
          templates: {
            blocks: {
              ...TEMPLATES.blocks,
              card: { reference: { '@block/use': '#/block/typo' } },
              notes: {
                reference: {
                  '@block/md': [
                    cell({ '@block/use': '#/block/badge' }),
                    cell({ '@block/use_lazy': '#/block/missing' }),
                  ].join('\n\n'),
                },
              },
            },
          },
        },
      }),
    ).toEqual({
      svc: [
        '/templates/blocks/card/reference References template "@frames/svc/index.page.json#/block/typo", which this file does not declare',
        '/templates/blocks/notes/reference/@block~1md References template "@frames/svc/index.page.json#/block/missing", which this file does not declare',
      ],
    });
  });

  test('a workflows file reports a local ref in a guide, when it declares no templates', async () => {
    expect(
      await errorsById({
        '@frames/svc/index.frame.json': VIEW,
        '@frames/svc/svc.workflows.json': {
          workflows: {
            errors: {
              title: 'Errors',
              enabled: true,
              schedule: { every: '5m' },
              execute: { threshold: { from: 'logs', value: 'count()' } },
              guide: cell({ '@block/use_lazy': '#/block/badge' }),
            },
          },
        },
      }),
    ).toEqual({
      '@frames/svc/svc.workflows.json': [
        '/workflows/errors/guide References template "@frames/svc/svc.workflows.json#/block/badge", which this file does not declare',
      ],
    });
  });

  test('a workflows file reports a local ref in a { use } guide', async () => {
    expect(
      await errorsById({
        '@frames/svc/index.frame.json': VIEW,
        '@frames/svc/svc.workflows.json': {
          workflows: {
            errors: {
              title: 'Errors',
              enabled: true,
              schedule: { every: '5m' },
              execute: { threshold: { from: 'logs', value: 'count()' } },
              guide: { use: { ref: '#/block/badge' } },
            },
          },
        },
      }),
    ).toEqual({
      '@frames/svc/svc.workflows.json': [
        '/workflows/errors/guide/use References template "@frames/svc/svc.workflows.json#/block/badge", which this file does not declare',
      ],
    });
  });

  test('an overlaid workflows file reports a local ref in a { use } guide of its base', async () => {
    expect(
      await errorsById({
        '@frames/svc/index.frame.json': VIEW,
        '@frames/svc/svc.workflows.json': {
          workflows: {
            errors: {
              title: 'Errors',
              enabled: true,
              schedule: { every: '5m' },
              execute: { threshold: { from: 'logs', value: 'count()' } },
              guide: { use: { ref: '#/block/badge' } },
            },
            // The `use` of an entry names a workflow template, which this check does not cover.
            latency: {
              title: 'Latency',
              enabled: true,
              schedule: { every: '5m' },
              use: { ref: '#latency' },
            },
          },
          templates: {
            workflows: {
              latency: {
                reference: { execute: { threshold: { from: 'logs', value: 'count()' } } },
              },
            },
          },
        },
        '@frames/svc/svc.workflows.overrides.json': {
          workflows: { errors: { title: 'Renamed' } },
        },
      }),
    ).toEqual({
      '@frames/svc/svc.workflows.json': [
        '/workflows/errors/guide/use References template "@frames/svc/svc.workflows.json#/block/badge", which this file does not declare',
      ],
    });
  });

  test('reports a use in Markdown nested in a Markdown cell at the outer text', async () => {
    expect(
      await errorsById({
        '@frames/svc/index.page.json': {
          title: 'Service',
          page: { '@block/fragment': null },
          templates: {
            blocks: {
              notes: {
                reference: {
                  '@block/md': cell({ '@block/md': cell({ '@block/use': '#/block/missing' }) }),
                },
              },
            },
          },
        },
      }),
    ).toEqual({
      svc: [
        '/templates/blocks/notes/reference/@block~1md References template "@frames/svc/index.page.json#/block/missing", which this file does not declare',
      ],
    });
  });

  test('an overlay that replaces Markdown drops the uses of the replaced text', async () => {
    const base = {
      '@frames/svc/index.frame.json': VIEW,
      '@frames/svc/notes/index.page.json': {
        title: 'Notes',
        page: { '@block/md': cell({ '@block/use': '#/block/missing' }) },
      },
    };
    const overlay = {
      '@frames/svc/notes/index.page.overrides.json': { page: { '@block/md': 'Plain text.' } },
    };
    expect({
      base: Object.keys(await errorsById(base)),
      overlaid: await errorsById({ ...base, ...overlay }),
    }).toEqual({ base: ['svc/notes'], overlaid: {} });
  });

  test("an overlay's local ref names a template of the base file", async () => {
    expect(
      await errorsById({
        '@frames/svc/index.page.json': {
          title: 'Service',
          page: { '@block/fragment': null },
          templates: {
            blocks: { ...TEMPLATES.blocks, card: { reference: { '@block/text': 'card' } } },
          },
        },
        '@frames/svc/index.page.overrides.json': {
          templates: { blocks: { card: { reference: { '@block/use': '#/block/badge' } } } },
        },
      }),
    ).toEqual({});
  });
});
