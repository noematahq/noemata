import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { FileEntry } from '@noemata/cwd/file_system';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import type { FrameTree } from './frame_tree.ts';
import { buildRouteTrie } from './route_trie.ts';
import { markdownIssues, markdownRouteIds } from './validate_markdown.ts';

function trieOf(ids: string[]) {
  const entries = new Map<string, FileEntry>();
  for (const id of ids) {
    const path = `@frames/${id}/index.frame.json`;
    entries.set(path, { path, hash: 'h' });
  }
  const tree: FrameTree = { entries, overlays: new Map(), packs: new Map() };
  return buildRouteTrie(tree);
}

const trie = trieOf(['host', 'services', 'services/{ServiceName}']);

function issuesOf(definition: Record<string, unknown>) {
  const document = MergedDocument.fromText(
    frameDocumentKind,
    JSON.stringify({ view: { tables: {} }, ...definition }),
    {
      path: '@frames/host/index.frame.json',
      cached: testInterning.cached,
    },
  );
  return markdownIssues(document, trie, new Set(['host/overview'])).map(
    ({ kind, message, pointer }) => ({ kind, message, pointer }),
  );
}

function fence(body: unknown, info = 'block'): string {
  return `\`\`\`${info}\n${typeof body === 'string' ? body : JSON.stringify(body)}\n\`\`\``;
}

describe('markdownIssues', () => {
  it('accepts valid cells, links, and frame attributes', () => {
    const guide = [
      'Prose.',
      fence({ '@block/text': 'ok' }),
      fence(
        { '@block/link': { route: { route: 'services', text: 'All services' } } },
        'block frame="services/checkout"',
      ),
      fence('SELECT 1', 'sql frame="host/overview"'),
    ].join('\n\n');
    expect(issuesOf({ page: { '@block/md': guide } })).toEqual([]);
  });

  it('reports invalid JSON, schema errors, and missing routes at the Markdown text', () => {
    const text = [
      fence('{ "@block/text": '),
      fence({ '@block/text': { size: 'huge', text: 'x' } }),
      fence({ '@block/link': { route: { route: 'nope', text: 'x' } } }),
      fence({ '@block/text': 'ok' }, 'block frame="missing/route"'),
      'See [a service](frame:services/{ServiceName}) and [nothing](frame:nope/{X}).',
    ].join('\n\n');
    expect(issuesOf({ page: { '@block/md': { text } } })).toMatchInlineSnapshot(`
      [
        {
          "kind": "link_target_not_found",
          "message": "Frame link "nope/{X}" does not resolve to a frame",
          "pointer": "/page/@block~1md/text",
        },
        {
          "kind": "json_syntax",
          "message": "Block cell 1: The cell ends before its JSON value is complete (ValueExpected at line 1, column 18)",
          "pointer": "/page/@block~1md/text",
        },
        {
          "kind": "schema",
          "message": "Block cell 2 at /@block~1text/size: Instance does not match any of ["2xs","xs","sm","md","lg","xl","2xl"].",
          "pointer": "/page/@block~1md/text",
        },
        {
          "kind": "link_target_not_found",
          "message": "Block cell 3 at /@block~1link/route: Link target "nope" does not resolve to a frame",
          "pointer": "/page/@block~1md/text",
        },
        {
          "kind": "link_target_not_found",
          "message": "Block cell 4: Cell frame "missing/route" does not resolve to a frame",
          "pointer": "/page/@block~1md/text",
        },
      ]
    `);
  });

  it('checks workflow guides and Markdown nested in a cell', () => {
    const nested = fence({
      '@block/md': fence({ '@block/frame': { route: 'gone', block: { '@block/text': 'x' } } }),
    });
    expect(
      issuesOf({
        workflows: {
          errors: {
            title: 'Errors',
            enabled: true,
            schedule: { every: '5m' },
            execute: { threshold: { from: 'logs', value: 'count()' } },
            guide: `Intro.\n\n${nested}`,
          },
        },
      }),
    ).toMatchInlineSnapshot(`
      [
        {
          "kind": "link_target_not_found",
          "message": "Block cell 1 at /@block~1md: Block cell 1 at /@block~1frame: Frame reference "gone" does not resolve to a frame",
          "pointer": "/workflows/errors/guide",
        },
      ]
    `);
  });
  it('requires a binding for each link placeholder of a guide with extend', () => {
    const workflow = (guide: unknown) => ({
      title: 'Errors',
      enabled: true,
      schedule: { every: '5m' },
      execute: { threshold: { from: 'logs', value: 'count()' } },
      guide,
    });
    expect(
      issuesOf({
        workflows: {
          bound: workflow({
            text: 'Open [the service](frame:services/{ServiceName}) or [the run](frame:services/{instance_key}).',
            extend: { ServiceName: { '@expr/get': 'service.Value' } },
          }),
          unbound: workflow({
            text: 'Open [the service](frame:services/{ServiceName}).',
            extend: { Service: 'api' },
          }),
          page_params: workflow('Open [the service](frame:services/{ServiceName}).'),
        },
      }),
    ).toMatchInlineSnapshot(`
      [
        {
          "kind": "link_param_missing",
          "message": "Frame link "services/{ServiceName}" has no extend binding for {ServiceName}",
          "pointer": "/workflows/unbound/guide/text",
        },
      ]
    `);
  });
});

describe('markdownRouteIds', () => {
  it('names frame links, cell frame attributes, and routes in block cells, including nested Markdown', () => {
    const text = [
      'See [a service](frame:services/{ServiceName}).',
      fence({ '@block/link': { route: { route: 'host/overview', text: 'Overview' } } }),
      fence('SELECT 1', 'sql frame="host"'),
      fence({ '@block/md': 'Nested [link](frame:services).' }),
      fence('{ "@block/text": '),
    ].join('\n\n');
    const document = MergedDocument.fromText(
      frameDocumentKind,
      JSON.stringify({ view: { tables: {} }, page: { '@block/md': text } }),
      { path: '@frames/host/index.frame.json', cached: testInterning.cached },
    );
    expect([...markdownRouteIds(document)]).toEqual([
      'services/{ServiceName}',
      'host/overview',
      'host',
      'services',
    ]);
  });
});
