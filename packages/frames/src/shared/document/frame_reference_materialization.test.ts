import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { MergedDocument } from './merged_document.ts';
import { frameDocumentKind } from './frame_document_kind.ts';
import { pageDocumentKind } from './page_document_kind.ts';

describe('relative frame ids', () => {
  test('a frame resolves its view import keys in their authored order', () => {
    const doc = documentFromDefinition(
      frameDocumentKind,
      {
        view: {
          imports: {
            '../../views/containers': { tables: ['containers'] },
            '@opentelemetry/views/hosts': { tables: ['hostmetrics'] },
            '../../../': { tables: [] },
          },
          tables: {},
        },
      },
      { path: '@frames/docker/containers/{ContainerName}/index.frame.json' },
    );

    expect(Object.entries(doc.definition.view.imports ?? {})).toEqual([
      ['docker/views/containers', { tables: ['containers'] }],
      ['@opentelemetry/views/hosts', { tables: ['hostmetrics'] }],
      // The root frame.
      ['', { tables: [] }],
    ]);
    expect(doc.materializationIssues).toEqual([]);
    // A pointer built from the resolved key finds the authored key's location.
    expect(doc.getLocation('/view/imports/docker~1views~1containers')).toEqual(
      doc.getLocation('/view/imports/..~1..~1views~1containers'),
    );
    expect(doc.getLocation('/view/imports/docker~1views~1containers/tables')).toBeDefined();
  });

  test('a frame reports an import that leaves @frames/ or repeats another import', () => {
    const doc = documentFromDefinition(
      frameDocumentKind,
      {
        view: {
          imports: {
            'docker/views/containers': { tables: ['containers'], where: "Name != ''" },
            './views/containers': { tables: ['containers'] },
            '../../outside': { tables: [] },
          },
          tables: {},
        },
      },
      { path: '@frames/docker/index.frame.json' },
    );

    expect(doc.definition.view.imports).toEqual({
      'docker/views/containers': { tables: ['containers'], where: "Name != ''" },
      './views/containers': { tables: ['containers'] },
      '../../outside': { tables: [] },
    });
    expect(doc.materializationIssues).toEqual([
      {
        kind: 'frame_reference',
        message: '"../../outside" leaves @frames/.',
        pointer: '/view/imports/..~1..~1outside',
      },
      {
        kind: 'frame_reference',
        message:
          'Import "./views/containers" names the frame "docker/views/containers", which this view already imports.',
        pointer: '/view/imports/.~1views~1containers',
      },
    ]);
  });

  test('a page resolves every literal frame reference and keeps the other forms', () => {
    const doc = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        page: {
          '@block/box': {
            children: [
              { '@block/frame': './summary' },
              { '@block/frame': { route: './containers/{ContainerName}', params: {} } },
              { '@block/frame': { frame_id: './kept' } },
              { '@block/context': { frame: '../hosts' } },
              { '@block/link': { route: { route: './containers/{ContainerName}' } } },
              { '@block/link': { route: { route: { '@expr/handlebars': './{{Name}}' } } } },
              { '@block/link': { route: { route: 'services/{ServiceName}' } } },
              {
                '@block/table': {
                  row_trigger: { link: { route: './containers/{ContainerName}' } },
                },
              },
              {
                '@block/waffle': {
                  cell_trigger: {
                    peek: {
                      click: { '@block/drawer': { title: 'Container' } },
                      link: { route: './containers' },
                    },
                  },
                  group_trigger: { link: { route: './hosts' } },
                },
              },
              {
                '@block/timeline': {
                  rail: {
                    event_trigger: { link: { route: './events' } },
                    labels: { trigger: { link: { route: './rules' } } },
                  },
                },
              },
              { '@block/link': { route: { route: '../../outside' } } },
              // Data that is not a frame reference.
              { '@block/text': { '@expr/literal': { frame: './raw', observed_route: './raw' } } },
              {
                '@block/tabs': {
                  links: { items: [{ route: './cpu' }, { route: { route: './memory' } }] },
                },
              },
            ],
          },
        },
      }),
      { path: '@frames/docker/index.page.json', cached: testInterning.cached },
    );

    const expected = [
      { '@block/frame': 'docker/summary' },
      { '@block/frame': { route: 'docker/containers/{ContainerName}', params: {} } },
      { '@block/frame': { frame_id: './kept' } },
      { '@block/context': { frame: 'hosts' } },
      { '@block/link': { route: { route: 'docker/containers/{ContainerName}' } } },
      { '@block/link': { route: { route: { '@expr/handlebars': './{{Name}}' } } } },
      { '@block/link': { route: { route: 'services/{ServiceName}' } } },
      { '@block/table': { row_trigger: { link: { route: 'docker/containers/{ContainerName}' } } } },
      {
        '@block/waffle': {
          cell_trigger: {
            peek: {
              click: { '@block/drawer': { title: 'Container' } },
              link: { route: 'docker/containers' },
            },
          },
          group_trigger: { link: { route: 'docker/hosts' } },
        },
      },
      {
        '@block/timeline': {
          rail: {
            event_trigger: { link: { route: 'docker/events' } },
            labels: { trigger: { link: { route: 'docker/rules' } } },
          },
        },
      },
      { '@block/link': { route: { route: '../../outside' } } },
      { '@block/text': { '@expr/literal': { frame: './raw', observed_route: './raw' } } },
      {
        '@block/tabs': {
          links: { items: [{ route: 'docker/cpu' }, { route: { route: 'docker/memory' } }] },
        },
      },
    ];
    expect(doc.definition).toEqual({ page: { '@block/box': { children: expected } } });
    expect(doc.materializationIssues).toEqual([
      {
        kind: 'frame_reference',
        message: '"../../outside" leaves @frames/.',
        pointer: '/page/@block~1box/children/10/@block~1link/route/route',
      },
    ]);
  });

  test('a page resolves file paths in the file and ref arms of links, and panel title links', () => {
    const doc = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        page: {
          '@block/box': {
            children: [
              { '@block/link': { file: './index.frame.json' } },
              { '@block/link': { file: { path: '../hosts/index.frame.json' } } },
              { '@block/link': { file: { path: { '@expr/get_context': 'Path' } } } },
              { '@block/link': { ref: './checks.workflows.json#errors' } },
              { '@block/link': { ref: { ref: '@frames/svc/a.workflows.json#latency' } } },
              { '@block/table': { row_trigger: { link: { ref: './checks.workflows.json#x' } } } },
              { '@block/panel': { title: 'Hosts', link: { route: '../hosts' } } },
              { '@block/waffle': { link: { file: './cells.page.json' } } },
              { '@block/arc': { pie: { link: { route: './services' } } } },
              // Data that is not a link target.
              {
                '@block/text': {
                  '@expr/literal': { link: { file: './payload.json', frame: './raw' } },
                },
              },
            ],
          },
        },
      }),
      { path: '@frames/docker/index.page.json', cached: testInterning.cached },
    );

    expect(doc.definition).toEqual({
      page: {
        '@block/box': {
          children: [
            { '@block/link': { file: '@frames/docker/index.frame.json' } },
            { '@block/link': { file: { path: '@frames/hosts/index.frame.json' } } },
            { '@block/link': { file: { path: { '@expr/get_context': 'Path' } } } },
            { '@block/link': { ref: '@frames/docker/checks.workflows.json#errors' } },
            { '@block/link': { ref: { ref: '@frames/svc/a.workflows.json#latency' } } },
            {
              '@block/table': {
                row_trigger: { link: { ref: '@frames/docker/checks.workflows.json#x' } },
              },
            },
            { '@block/panel': { title: 'Hosts', link: { route: 'hosts' } } },
            { '@block/waffle': { link: { file: '@frames/docker/cells.page.json' } } },
            { '@block/arc': { pie: { link: { route: 'docker/services' } } } },
            {
              '@block/text': {
                '@expr/literal': { link: { file: './payload.json', frame: './raw' } },
              },
            },
          ],
        },
      },
    });
    expect(doc.materializationIssues).toEqual([]);
  });

  test("a workflows file resolves a detection's observed_route", () => {
    const doc = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({
        workflows: {
          container_gone: {
            execute: {
              disappears: {
                key: ['ContainerName'],
                observed_route: './containers/{ContainerName}',
              },
            },
          },
        },
      }),
      { path: '@frames/docker/detectors.workflows.json', cached: testInterning.cached },
    );

    expect(doc.definition).toMatchObject({
      workflows: {
        container_gone: {
          execute: { disappears: { observed_route: 'docker/containers/{ContainerName}' } },
        },
      },
    });
  });
});
