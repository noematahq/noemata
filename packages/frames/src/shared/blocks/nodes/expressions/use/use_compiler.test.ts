import noop from 'lodash-es/noop.js';
import { describe, expect, test, vi } from 'vitest';
import { ValidationError } from '@noemata/tinyschema';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import type { RuntimeError } from '../../../runtime/engine_errors.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { MergedDocument } from '../../../../document/merged_document.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

function createDocumentWithTemplates(
  templates: TemplatesDefinition,
): MergedDocument<'page_definition'> {
  const definition: PageDefinition = {
    title: 'Test',
    page: { '@block/fragment': null },
    templates,
  };
  return documentFromDefinition(pageDocumentKind, definition, { path: '@frames/test.page.json' });
}

describe('@expr/use', () => {
  test('compiles a reference template (string shorthand)', async () => {
    const document = createDocumentWithTemplates({
      expressions: {
        pi: {
          reference: { '@expr/literal': 3.14 },
        },
      },
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document }),
    );

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          value: { '@expr/use': '#/expr/pi' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{value}}' } },
        },
      },
    });

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: '3.14' });

    engine.dispose();
  });

  test('compiles a partial template with params bound into context', async () => {
    const document = createDocumentWithTemplates({
      expressions: {
        identity: {
          partial: {
            parameters: {
              type: 'object',
              properties: { value: { type: 'string' } },
            },
            template: { '@expr/get_context': 'value' },
          },
        },
      },
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document }),
    );

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: {
            '@expr/use': { ref: '#/expr/identity', params: { value: 'pong' } },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: 'pong' });

    engine.dispose();
  });

  test('updates when params change but ref stays the same', async () => {
    const document = createDocumentWithTemplates({
      expressions: {
        identity: {
          partial: {
            parameters: {
              type: 'object',
              properties: { value: { type: 'string' } },
            },
            template: { '@expr/get_context': 'value' },
          },
        },
      },
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document }),
    );

    const first = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/use': { ref: '#/expr/identity', params: { value: 'ping' } } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });
    expect(first.errorCount).toBe(0);
    expect(first.root?.props).toMatchObject({ text: 'ping' });

    engine.render({
      '@block/context': {
        extend: {
          result: { '@expr/use': { ref: '#/expr/identity', params: { value: 'pong' } } },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });
    await engine.waitUntilSettled();
    const second = engine.buildSnapshot();
    expect(second.errorCount).toBe(0);
    expect(second.root?.props).toMatchObject({ text: 'pong' });

    engine.dispose();
  });

  test('throws ValidationError when partial params do not match the schema', async () => {
    const document = createDocumentWithTemplates({
      expressions: {
        identity: {
          partial: {
            parameters: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
            template: { '@expr/get_context': 'value' },
          },
        },
      },
    });
    const onError = vi.fn();
    const engine = await createTestEngine(
      undefined,
      undefined,
      onError,
      createMockFrameRuntime({ document }),
    );

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          result: { '@expr/use': '#/expr/identity' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{result}}' } },
        },
      },
    });

    expect(snapshot.errorCount).toBeGreaterThan(0);
    const errors = onError.mock.calls.map(([err]) => err as RuntimeError);
    const hasValidationCause = errors.some((err) => {
      let current: unknown = err;
      while (current instanceof Error) {
        if (current instanceof ValidationError) {
          return true;
        }
        current = current.cause;
      }
      return false;
    });
    expect(hasValidationCause).toBe(true);

    engine.dispose();
  });
});
