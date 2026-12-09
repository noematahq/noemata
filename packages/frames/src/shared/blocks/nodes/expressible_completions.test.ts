import { beforeAll, describe, expect, test } from 'vitest';
import type { JSONSchema, LanguageService } from 'vscode-json-languageservice';
import { getLanguageService, TextDocument } from 'vscode-json-languageservice';
import type { Schema } from '@noemata/tinyschema';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { expressibleSizeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import {
  expressibleScalarSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';

/**
 * What an editor offers inside a slot, measured rather than reasoned about.
 *
 * Narrowing a slot is only half the job: a validator that rejects
 * `{ "@expr/query": … }` in a `size` is no help if the editor suggested it in
 * the first place and then underlined its own suggestion. Completion follows
 * different rules from validation — every schema *matching* the location
 * contributes property names — so the fix (pointing the slot at a narrowed
 * `Expression` head rather than `allOf`-ing a constraint onto the broad one) has
 * to be checked against a real language service.
 *
 * This is `vscode-json-languageservice` at the exact version `monaco-editor`
 * bundles into its JSON worker (5.3.11 for monaco 0.52.2 — see monaco's own
 * `devDependencies`), so what this asserts is what the app's editor does. Bump
 * the pin in lockstep with `monaco-editor`.
 */
describe('expression completions inside a slot', () => {
  let service: LanguageService;

  const complete = async (root: Schema, text: string): Promise<string[]> => {
    const offset = text.indexOf('|');
    const document = TextDocument.create(
      'inmemory://model/frame.json',
      'json',
      0,
      text.replace('|', ''),
    );
    // Two independent models of the same JSON Schema document; the shapes agree
    // structurally, so the boundary is an assertion rather than a conversion.
    const schema = blocksDocument.serialize({ root }) as JSONSchema;
    // The service keys schemas by uri; a fresh one per root keeps the
    // association unambiguous across cases.
    service.configure({
      schemas: [{ uri: 'inmemory://slot.json', fileMatch: ['*.json'], schema }],
    });
    const completions = await service.doComplete(
      document,
      document.positionAt(offset),
      service.parseJSONDocument(document),
    );
    return (completions?.items ?? []).map((item) => item.label);
  };

  beforeAll(() => {
    service = getLanguageService({ schemaRequestService: async () => '{}' });
  });

  test('offers only the ids the slot admits', async () => {
    const offered = await complete(expressibleSizeSchema, '{ "@expr/|" }');
    expect([...offered].sort()).toEqual([
      '@expr/case',
      '@expr/cel',
      '@expr/context',
      '@expr/context_state',
      '@expr/from_expression_json',
      '@expr/get',
      '@expr/get_context',
      '@expr/handlebars',
      '@expr/json_parse',
      '@expr/literal',
      '@expr/local_state',
      '@expr/resolve',
      '@expr/scalar',
      '@expr/secret',
      '@expr/state',
      '@expr/struct/query',
      '@expr/url_state',
      '@expr/use',
      '@expr/use_lazy',
      '@expr/workflow_state',
    ]);
  });

  test('never offers a table-producing expression where a table cannot go', async () => {
    for (const slot of [expressibleSizeSchema, expressibleStringSchema]) {
      expect(await complete(slot, '{ "@expr/|" }')).not.toContain('@expr/query');
    }
  });

  test('offers one where the block coerces a table down to its sole cell', async () => {
    // `coerces` on `@block/stat`'s value — the reading may come from a query.
    expect(await complete(expressibleScalarSchema, '{ "@expr/|" }')).toContain('@expr/query');
  });

  test('offers the slot value type inside an expression that carries one', async () => {
    // The value bag reaches the editor too, not just the validator: an
    // `@expr/literal` payload completes to the `Size` enum rather than to "any
    // string". (Only one `$ref` hop deep — a value behind the slot's own
    // `if`/`then`/`else` gate, such as a case branch, completes to nothing;
    // that is the language service's own limit and predates this shape.)
    const offered = await complete(expressibleSizeSchema, '{ "@expr/literal": "|" }');
    expect(offered).toContain('"md"');
    expect(offered).not.toContain('"enormous"');
  });

  test.each([
    {
      text: '{ "@block/column": { "|" } }',
      fields: ['items', 'padding', 'gap', 'background_color'],
    },
    { text: '{ "@block/panel": { "|" } }', fields: ['title', 'padding', 'chrome', 'id', 'block'] },
    {
      text: '{ "@block/kv": { "from": "data", "columns": [], "|" } }',
      fields: ['title', 'padding', 'direction'],
    },
  ])('offers shared properties in $text', async ({ text, fields }) => {
    expect(await complete(blockSchema, text)).toEqual(expect.arrayContaining(fields));
  });
});
