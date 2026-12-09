import { BehaviorSubject } from 'rxjs';
import { expect, test } from 'vitest';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

async function engineWith(templates: TemplatesDefinition) {
  const document = documentFromDefinition(
    pageDocumentKind,
    { title: 'Test', page: { '@block/fragment': null }, templates },
    { path: '@frames/test.page.json' },
  );
  return createTestEngine(undefined, undefined, undefined, createMockFrameRuntime({ document }));
}

test('evaluates parameters in the caller scope, applies defaults, and propagates changes', async () => {
  const suffix = { type: 'string' as const, default: '!' };
  const engine = await engineWith({
    expressions: {
      greeting: {
        partial: {
          parameters: {
            type: 'object',
            properties: { name: { type: 'string' }, suffix },
            required: ['name'],
            additionalProperties: false,
          },
          template: { '@expr/handlebars': '{{name}}{{suffix}}' },
        },
      },
    },
  });
  try {
    const name = new BehaviorSubject('Alice');
    engine.getRootContext().set('name', name);
    let snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          greeting: {
            '@expr/use': { ref: '#greeting', params: { name: { '@expr/get': 'name' } } },
          },
        },
        block: { '@block/text': { text: { '@expr/get': 'greeting' } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: 'Alice!' });
    name.next('Bob');
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: 'Bob!' });
  } finally {
    engine.dispose();
  }
});

test('parameter expressions read caller siblings and expression-shaped results stay data', async () => {
  const engine = await engineWith({
    expressions: {
      pair: {
        partial: {
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              original: { type: 'string' },
              payload: { type: 'object', properties: {} },
            },
          },
          template: {
            '@expr/spread': [
              { '@expr/object': { key: 'original', value: { '@expr/get': 'original' } } },
              { '@expr/object': { key: 'payload', value: { '@expr/get': 'payload' } } },
            ],
          },
        },
      },
    },
  });
  try {
    engine.getRootContext().set('name', new BehaviorSubject('caller'));
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/use': {
              ref: '#pair',
              params: {
                name: 'callee',
                original: { '@expr/get': 'name' },
                payload: { '@expr/literal': { '@expr/get': 'missing' } },
              },
            },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{result.original}}' } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: 'caller' });
  } finally {
    engine.dispose();
  }
});

test.each(['tuple', 'object', 'pipeline'] as const)(
  'applies operator templates with %s source syntax and preserves source scope',
  async (form) => {
    const engine = await engineWith({
      expressions: {
        parse: {
          partial: {
            parameters: { type: 'object', properties: { source: { type: 'string' } } },
            template: { '@expr/json_parse': {} },
          },
        },
        configured: { reference: { '@expr/use': { ref: '#parse', params: { source: 'callee' } } } },
      },
    });
    try {
      const source = new BehaviorSubject('{"value":"first"}');
      engine.getRootContext().set('source', source);
      const from = { '@expr/get': 'source' } as const;
      const expression =
        form === 'tuple'
          ? { '@expr/use': [from, '#configured'] as [typeof from, string] }
          : form === 'object'
            ? { '@expr/use': { from, ref: '#configured' } }
            : {
                '@expr/pipeline': [from, { '@expr/use': '#configured' }] as [
                  typeof from,
                  { '@expr/use': string },
                ],
              };
      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          extend: { result: expression },
          block: { '@block/text': { text: { '@expr/handlebars': '{{result.value}}' } } },
        },
      });
      expect(snapshot.errorCount).toBe(0);
      expect(snapshot.root?.props).toMatchObject({ text: 'first' });
      source.next('{"value":"second"}');
      await engine.waitUntilSettled();
      expect(engine.buildSnapshot().root?.props).toMatchObject({ text: 'second' });
    } finally {
      engine.dispose();
    }
  },
);

test('context entries resolve operator templates and honor explicit template sources', async () => {
  const engine = await engineWith({
    expressions: {
      parse: { reference: { '@expr/json_parse': {} } },
      configured: {
        reference: { '@expr/json_parse': { from: { '@expr/literal': '"configured"' } } },
      },
    },
  });
  try {
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/pipeline': [
              { '@expr/literal': '"incoming"' },
              {
                '@expr/set_context': {
                  entries: {
                    parsed: { '@expr/use': '#parse' },
                    configured: { '@expr/use': '#configured' },
                  },
                },
              },
              {
                '@expr/pipeline': {
                  from: { '@expr/handlebars': '{{parsed}} / {{configured}}' },
                  steps: [],
                },
              },
            ],
          },
        },
        block: { '@block/text': { text: { '@expr/get': 'result' } } },
      },
    });
    expect({ errors: snapshot.errorCount, props: snapshot.root?.props }).toMatchObject({
      errors: 0,
      props: { text: 'incoming / configured' },
    });
  } finally {
    engine.dispose();
  }
});

test.each(['expression', 'operator'] as const)(
  'resolves the same complete template in %s position',
  async (position) => {
    const engine = await engineWith({
      expressions: {
        parse: { reference: { '@expr/json_parse': { from: { '@expr/literal': '"configured"' } } } },
      },
    });
    try {
      const call = { '@expr/use': '#parse' } as const;
      const expression =
        position === 'expression'
          ? call
          : {
              '@expr/pipeline': [{ '@expr/literal': '"incoming"' }, call] as const,
            };
      const snapshot = await renderAndSettle(engine, {
        '@block/text': { text: expression },
      });
      expect({ errors: snapshot.errorCount, props: snapshot.root?.props }).toMatchObject({
        errors: 0,
        props: { text: 'configured' },
      });
    } finally {
      engine.dispose();
    }
  },
);

test.each(['expression', 'operator'] as const)(
  'rejects a template body incompatible with %s invocation',
  async (position) => {
    const engine = await engineWith({
      expressions: {
        source_less: { reference: { '@expr/json_parse': {} } },
        expression_only: { reference: { '@expr/get': 'value' } },
      },
    });
    try {
      engine.getRootContext().set('value', new BehaviorSubject('context'));
      const expression =
        position === 'expression'
          ? ({ '@expr/use': '#source_less' } as const)
          : ({
              '@expr/pipeline': [
                { '@expr/literal': '"incoming"' },
                { '@expr/use': '#expression_only' },
              ],
            } as const);
      const snapshot = await renderAndSettle(engine, { '@block/text': { text: expression } });
      expect(snapshot.errorCount).toBeGreaterThan(0);
      expect(JSON.stringify(snapshot)).toContain(`cannot be invoked as an ${position}`);
    } finally {
      engine.dispose();
    }
  },
);
