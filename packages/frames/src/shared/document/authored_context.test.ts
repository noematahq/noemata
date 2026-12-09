import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { applyOverlay, frameOverlay, pageOverlay } from '../override/apply_overlay.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { templateUseSites } from '../templates/walk_use_refs.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import { MergedDocument } from './merged_document.ts';
import { frameDocumentKind } from './frame_document_kind.ts';
import { NotebookCellDocument, type SourceDocument } from './source_document.ts';
import { pageDocumentKind } from './page_document_kind.ts';

/**
 * The role recorded for every fragment of `document`, keyed by pointer. A
 * parsed file records the roles of its fragments, so a merged document reads
 * the role of a fragment from the last source that authored its pointer.
 */
function fragmentRoles(document: SourceDocument<unknown> | MergedDocument): Record<string, string> {
  const sources = document instanceof MergedDocument ? document.sources : [document];
  const roleOf = (pointer: string) =>
    sources.map((source) => source.getFragmentRole(pointer)).findLast((role) => role !== undefined);
  return Object.fromEntries(
    [...document.getFragments().keys()]
      .sort()
      .map((pointer) => [pointer, roleOf(pointer) ?? 'unregistered']),
  );
}

describe('authored contexts', () => {
  test('a page body expects blocks, and their props expect values and expressions', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/grid': {
            items: [
              { '@block/text': { text: { '@expr/get': 'name' } } },
              { '@block/table': { from: { '@expr/query': { from: 'logs' } } } },
            ],
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/page': 'block',
      '/page/@block~1grid/items/0': 'block',
      '/page/@block~1grid/items/0/@block~1text/text': 'expression',
      '/page/@block~1grid/items/1': 'block',
      '/page/@block~1grid/items/1/@block~1table/from': 'expression',
    });
  });

  test('a bare page input is the input of @block/page', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: { title: 'Body', '@block/text': { text: 'hello' } },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({ '/page/@block~1text': 'block' });
  });

  test('a route body holds nodes', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: { '@block/outlet': {} },
        routes: {
          default: 'overview',
          children: {
            overview: { title: 'Overview', '@block/use': { ref: '#/block/body', id: 'body' } },
            usage: { title: 'Usage', block: { '@block/text': { text: { '@expr/get': 'name' } } } },
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/page': 'block',
      '/routes/children/overview/@block~1use': 'block',
      '/routes/children/usage/block': 'block',
      '/routes/children/usage/block/@block~1text/text': 'expression',
    });
  });

  test('a literal payload is data regardless of its keys', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/from_block_json': {
            '@expr/literal': {
              '@block/case': {
                lookup: {
                  from: { '@expr/get': 'status' },
                  cases: { ok: { '@block/text': 'fine' } },
                },
              },
            },
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/page': 'block',
      '/page/@block~1from_block_json': 'expression',
      '/page/@block~1from_block_json/@expr~1literal': 'data',
      '/page/@block~1from_block_json/@expr~1literal/@block~1case/lookup/cases/ok': 'data',
      '/page/@block~1from_block_json/@expr~1literal/@block~1case/lookup/from': 'data',
    });
  });

  test('a pipeline has an expression head and operator steps in each of its forms', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/table': {
            from: {
              '@expr/pipeline': [
                { '@expr/query': { from: 'logs' } },
                { '@expr/map': { fields: {} } },
                { '@expr/pipeline': { steps: [{ '@expr/filter': { where: {} } }] } },
              ],
            },
            columns: {
              '@expr/pipeline': [{ '@expr/get': 'rows' }, { steps: [{ '@expr/map': { a: 1 } }] }],
            },
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/page': 'block',
      '/page/@block~1table/columns': 'expression',
      '/page/@block~1table/columns/@expr~1pipeline/0': 'expression',
      '/page/@block~1table/columns/@expr~1pipeline/1/steps/0': 'operator',
      '/page/@block~1table/from': 'expression',
      '/page/@block~1table/from/@expr~1pipeline/0': 'expression',
      '/page/@block~1table/from/@expr~1pipeline/1': 'operator',
      '/page/@block~1table/from/@expr~1pipeline/2': 'operator',
      '/page/@block~1table/from/@expr~1pipeline/2/@expr~1pipeline/steps/0': 'operator',
    });
  });

  test('template bodies expect their kind while parameters are data', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: { '@block/text': 'hello' },
        templates: {
          blocks: {
            card: { reference: { '@block/panel': { title: 'Card' } } },
            form: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: { body: { default: { '@block/text': 'default' } } },
                },
                template: { '@block/text': { text: { '@expr/get': 'body' } } },
              },
            },
          },
          expressions: {
            rows: { reference: { '@expr/query': { from: 'logs' } } },
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/page': 'block',
      '/templates/blocks/card/reference': 'block',
      '/templates/blocks/form/partial/parameters/properties/body/default': 'data',
      '/templates/blocks/form/partial/template': 'block',
      '/templates/blocks/form/partial/template/@block~1text/text': 'expression',
      '/templates/expressions/rows/reference': 'expression',
    });
  });

  test('template configure previews use blocks and field options accept expressions', () => {
    const block = { '@block/use': './helpers.templates.json#preview' };
    const expression = { '@expr/use': './helpers.templates.json#options' };
    const template = { '@block/text': 'body' };
    const parameters = { type: 'object', properties: {} };
    const document = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: {
          blocks: {
            form: {
              partial: {
                parameters,
                configure: {
                  form: {
                    preview: block,
                    fields: [
                      {
                        key: 'service',
                        preview: block,
                        select: {
                          default: { '@expr/get': 'name' },
                          options: expression,
                        },
                      },
                    ],
                  },
                },
                template,
              },
            },
            wizard: {
              partial: {
                parameters,
                configure: {
                  wizard: {
                    preview: block,
                    steps: [{ title: 'Target', preview: block, fields: [] }],
                  },
                },
                template,
              },
            },
          },
        },
      }),
      { path: '@frames/dir/test.templates.json', cached: testInterning.cached },
    );
    const form = '/templates/blocks/form/partial/configure/form';
    const wizard = '/templates/blocks/wizard/partial/configure/wizard';
    expect(fragmentRoles(document)).toEqual({
      [`${form}/fields/0/preview`]: 'block',
      [`${form}/fields/0/select/default`]: 'expression',
      [`${form}/fields/0/select/options`]: 'expression',
      [`${form}/preview`]: 'block',
      [`${wizard}/preview`]: 'block',
      [`${wizard}/steps/0/preview`]: 'block',
      '/templates/blocks/form/partial/template': 'block',
      '/templates/blocks/wizard/partial/template': 'block',
    });
    expect(templateUseSites(document.definition).map(({ ref }) => ref)).toEqual([
      '@frames/dir/helpers.templates.json#preview',
      '@frames/dir/helpers.templates.json#preview',
      '@frames/dir/helpers.templates.json#options',
      '@frames/dir/helpers.templates.json#preview',
      '@frames/dir/helpers.templates.json#preview',
    ]);
    expect([...document.refs.templateFiles]).toEqual(['@frames/dir/helpers.templates.json']);
  });

  test('a frame view treats expression-shaped values as data', () => {
    const document = MergedDocument.fromText(
      frameDocumentKind,
      JSON.stringify({
        view: {
          from: 'logs',
          with: { count: { '@expr/query': { from: 'logs' } } },
        },
        settings: { timerange: { '@expr/timerange': 'now-1h' } },
      }),
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/settings/timerange': 'data',
      '/view/with/count': 'data',
    });
  });

  test('a detector query and its attachments expect expressions', () => {
    const document = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({
        workflows: {
          errors: {
            title: 'Errors',
            enabled: true,
            schedule: false,
            execute: {
              threshold: {
                from: { '@expr/query': { from: 'logs', where: 'level = {level:String}' } },
                value: 'count()',
                then: {
                  page: { '@expr/use': '#/workflow/page' },
                  log: 'other.workflows.json#/log',
                },
              },
            },
          },
          steps: {
            title: 'Steps',
            enabled: true,
            schedule: false,
            execute: {
              steps: [{ '@expr/query': { from: 'logs' } }, { '@expr/map': { fields: {} } }],
            },
            then: 'other.workflows.json#/log',
          },
        },
      }),
      { path: '@frames/test.workflows.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/workflows/errors/execute/threshold/from': 'expression',
      '/workflows/errors/execute/threshold/then/log': 'expression',
      '/workflows/errors/execute/threshold/then/page': 'expression',
      '/workflows/steps/execute/steps/0': 'expression',
      '/workflows/steps/execute/steps/1': 'operator',
      '/workflows/steps/then': 'expression',
    });
  });

  test('detector options, nested query levels, and guide parameters hold expressions', () => {
    const use = { '@expr/use': './helpers.templates.json#value' };
    const document = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({
        workflows: {
          changes: {
            title: 'Changes',
            enabled: true,
            schedule: false,
            guide: { use: { ref: './helpers.templates.json#guide', params: { window: use } } },
            execute: {
              changes: {
                from: { query: { from: use, select: 'count()' } },
                value: 'count()',
                window: use,
                alert: { for: { up: use }, levels: { warning: { above: 1 } } },
              },
            },
          },
        },
      }),
      { path: '@frames/dir/test.workflows.json', cached: testInterning.cached },
    );
    const resolved = { '@expr/use': '@frames/dir/helpers.templates.json#value' };
    expect(document.definition).toMatchObject({
      workflows: {
        changes: {
          guide: { use: { params: { window: resolved } } },
          execute: {
            changes: {
              from: { query: { from: resolved } },
              window: resolved,
              alert: { for: { up: resolved } },
            },
          },
        },
      },
    });
    const changes = '/workflows/changes/execute/changes';
    expect(fragmentRoles(document)).toEqual({
      [`${changes}/alert/for/up`]: 'expression',
      [`${changes}/from/query/from`]: 'expression',
      [`${changes}/window`]: 'expression',
      '/workflows/changes/guide/use/params/window': 'expression',
    });
    expect([...document.refs.templateFiles]).toEqual(['@frames/dir/helpers.templates.json']);
  });

  test('unknown positions use a fragment type’s registered input context', () => {
    const document = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({
        workflows: {
          literal: { execute: { '@expr/literal': { '@block/text': 'data' } } },
        },
      }),
      { path: '@frames/test.workflows.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/workflows/literal/execute': 'unknown',
      '/workflows/literal/execute/@expr~1literal': 'data',
    });
  });

  test('a two-item pipeline treats its second item with steps as props', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/table': {
            from: {
              '@expr/pipeline': [
                { '@expr/get': 'rows' },
                { steps: [{ '@expr/map': { a: 1 } }] },
                { '@expr/filter': { where: {} } },
              ],
            },
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(fragmentRoles(document)).toEqual({
      '/page': 'block',
      '/page/@block~1table/from': 'expression',
      '/page/@block~1table/from/@expr~1pipeline/0': 'expression',
      '/page/@block~1table/from/@expr~1pipeline/1/steps/0': 'expression',
      '/page/@block~1table/from/@expr~1pipeline/2': 'operator',
    });
  });

  test('references in a data position stay as authored', () => {
    const data = {
      use: { '@block/use': './card.templates.json#card' },
      secret: { '@expr/secret': './token.secret.json' },
      file: { '@expr/from_json': './rows.json' },
      md: { '@block/md': { file: './notes.md' } },
      frame: { '@block/frame': './child' },
    };
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/from_block_json': { '@expr/literal': data },
        },
        settings: { unknown: data },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(document.definition).toMatchObject({
      page: { '@block/from_block_json': { '@expr/literal': data } },
      settings: { unknown: data },
    });
    expect([...document.refs.templateFiles]).toEqual([]);
    expect(
      document.sources[0].getFragmentRole('/page/@block~1from_block_json/@expr~1literal/use'),
    ).toBe('data');
  });

  test('analysis treats every data position as data', () => {
    const use = { '@block/use': './card.templates.json#card' };
    const page = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: { '@block/use': './live.templates.json#card' },
        settings: { nested: { use } },
        templates: {
          blocks: {
            form: {
              partial: {
                parameters: { properties: { body: { default: use } } },
                template: { '@block/use': './body.templates.json#body' },
              },
            },
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    expect(templateUseSites(page.definition).map(({ ref }) => ref)).toEqual([
      '@frames/live.templates.json#card',
      '@frames/body.templates.json#body',
    ]);

    const workflows = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({
        workflows: {
          data: { '@expr/use': './own.templates.json#own' },
          live: { title: 'Live', then: { '@expr/use': './then.templates.json#then' } },
        },
      }),
      { path: '@frames/test.workflows.json', cached: testInterning.cached },
    );
    expect(templateUseSites(workflows.definition).map(({ ref }) => ref)).toEqual([
      '@frames/then.templates.json#then',
    ]);
  });

  test('a merged frame does not collect refs from data', () => {
    const base = MergedDocument.fromText(
      frameDocumentKind,
      JSON.stringify({
        view: {
          tables: { logs: { table: { with: { a: { '@expr/use': './base.templates.json#a' } } } } },
        },
      }),
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const merged = applyOverlay(
      frameOverlay,
      base,
      JSON.stringify({ view: { tables: { logs: { table: { with: { b: 'count()' } } } } } }),
      '@frames/test.frame.overrides.json',
    );
    expect(templateUseSites(merged.definition)).toEqual([]);
    expect([...merged.refs.templateFiles]).toEqual([]);
  });

  test('a merged page does not collect refs from a literal payload', () => {
    const base = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/grid': {
            items: [{ '@block/from_block_json': { '@expr/literal': { '@block/use': './a#b' } } }],
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    const merged = applyOverlay(
      pageOverlay,
      base,
      JSON.stringify({
        page: {
          '@block/grid': {
            items: [{ '@block/from_block_json': { '@expr/literal': { '@block/use': './c#d' } } }],
          },
        },
      }),
      '@frames/test.page.overrides.json',
    );
    expect([...merged.refs.templateFiles]).toEqual([]);
  });

  test('a merged page keeps the context of the file that authored each fragment', () => {
    const base = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Page',
        page: {
          '@block/grid': {
            items: [{ '@block/text': { text: { '@expr/get': 'name' } } }],
          },
        },
      }),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    const merged = applyOverlay(
      pageOverlay,
      base,
      JSON.stringify({
        page: {
          '@block/grid': {
            items: [{ '@block/stat': { title: 'Count', value: { '@expr/get': 'count' } } }],
          },
        },
      }),
      '@frames/test.page.overrides.json',
    );
    expect(fragmentRoles(merged)).toEqual({
      '/page': 'block',
      '/page/@block~1grid/items/0': 'block',
      '/page/@block~1grid/items/0/@block~1stat/value': 'expression',
    });
  });

  test('a notebook cell is a block', () => {
    const document = NotebookCellDocument.fromText(
      JSON.stringify({ '@block/text': { text: { '@expr/get': 'name' } } }),
      { path: '@frames/notes.md' },
    );
    expect(fragmentRoles(document)).toEqual({
      '': 'block',
      '/@block~1text/text': 'expression',
    });
  });
});
