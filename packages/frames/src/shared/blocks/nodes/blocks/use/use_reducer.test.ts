import noop from 'lodash-es/noop.js';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { ValidationError } from '@noemata/tinyschema';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';
import { templatesDocumentKind } from '../../../../templates/templates_document_kind.ts';
import { contextDocument } from '../../../../templates/template_registry.ts';
import { RuntimeError } from '../../../runtime/engine_errors.ts';
import { RegistryTypeNotRegisteredError } from '../../../runtime/registry_errors.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

function createDocumentWithTemplates(
  templates: TemplatesDefinition,
): MergedDocument<'page_definition'> {
  return documentFromDefinition(
    pageDocumentKind,
    { title: 'Test', page: { '@block/fragment': null }, templates },
    { path: '@frames/test.page.json' },
  );
}

describe('@block/use', () => {
  test('renders a reference template (string shorthand)', async () => {
    const document = createDocumentWithTemplates({
      blocks: {
        hello: {
          reference: { '@block/text': { text: 'Hello' } },
        },
      },
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document }),
    );

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/use': '#/block/hello',
    });

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.type).toBe('@element/text');
    expect(snapshot.root?.props).toMatchObject({ text: 'Hello' });

    engine.dispose();
  });

  test('renders a partial template with params bound into context', async () => {
    const document = createDocumentWithTemplates({
      blocks: {
        greet: {
          partial: {
            parameters: {
              type: 'object',
              properties: { name: { type: 'string' } },
            },
            template: {
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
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

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/use': { ref: '#/block/greet', params: { name: 'World' } },
    });

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.type).toBe('@element/text');
    expect(snapshot.root?.props).toMatchObject({ text: 'World' });

    engine.dispose();
  });

  test('throws ValidationError when partial params do not match the schema', async () => {
    const document = createDocumentWithTemplates({
      blocks: {
        greet: {
          partial: {
            parameters: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
            template: {
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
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

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/use': '#/block/greet',
    });

    expect(snapshot.errorCount).toBe(1);
    const error = snapshot.root?.error;
    expect(RuntimeError.is(error)).toBe(true);
    expect(error?.cause).toBeInstanceOf(ValidationError);

    engine.dispose();
  });

  test('throws when the referenced template is not registered', async () => {
    const document = createDocumentWithTemplates({});
    const onError = vi.fn();
    const engine = await createTestEngine(
      undefined,
      undefined,
      onError,
      createMockFrameRuntime({ document }),
    );

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/use': '#/block/missing',
    });

    expect(snapshot.errorCount).toBe(1);
    const error = snapshot.root?.error;
    expect(RuntimeError.is(error)).toBe(true);
    expect(RegistryTypeNotRegisteredError.is(error?.cause)).toBe(true);

    engine.dispose();
  });

  test('updates when params change but ref stays the same', async () => {
    const document = createDocumentWithTemplates({
      blocks: {
        greet: {
          partial: {
            parameters: {
              type: 'object',
              properties: { name: { type: 'string' } },
            },
            template: {
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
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

    const first = await renderUnwrappedAndSettle(engine, {
      '@block/use': { ref: '#/block/greet', params: { name: 'Alice' } },
    });
    expect(first.errorCount).toBe(0);
    expect(first.root?.props).toMatchObject({ text: 'Alice' });

    engine.render({
      '@block/use': { ref: '#/block/greet', params: { name: 'Bob' } },
    });
    await engine.waitUntilSettled();
    const second = buildUnwrappedSnapshot(engine);
    expect(second.errorCount).toBe(0);
    expect(second.root?.props).toMatchObject({ text: 'Bob' });

    engine.dispose();
  });

  test('updates when ref switches to a different template', async () => {
    const document = createDocumentWithTemplates({
      blocks: {
        hello: {
          reference: { '@block/text': { text: 'Hello' } },
        },
        goodbye: {
          reference: { '@block/text': { text: 'Goodbye' } },
        },
      },
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document }),
    );

    const first = await renderUnwrappedAndSettle(engine, { '@block/use': '#/block/hello' });
    expect(first.errorCount).toBe(0);
    expect(first.root?.props).toMatchObject({ text: 'Hello' });

    engine.render({ '@block/use': '#/block/goodbye' });
    await engine.waitUntilSettled();
    const second = buildUnwrappedSnapshot(engine);
    expect(second.errorCount).toBe(0);
    expect(second.root?.props).toMatchObject({ text: 'Goodbye' });

    engine.dispose();
  });

  test('a local ref authored in the frame resolves through the frame path it is qualified with', async () => {
    // Materialization qualifies `#/block/hello` to
    // `@frames/test.page.json#/block/hello`; the registry registers the
    // render document's templates under its own path, so the ref resolves.
    const frameDocument = MergedDocument.fromText(
      pageDocumentKind,
      `{
  "templates": {
    "blocks": {
      "hello": { "reference": { "@block/text": { "text": "Hello" } } }
    }
  },
  "page": { "@block/use": "#/block/hello" }
}`,
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    const page = frameDocument.definition.page as AbstractBlock;
    expect(page).toEqual({ '@block/use': '@frames/test.page.json#/block/hello' });

    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document: frameDocument }),
    );
    const snapshot = await renderUnwrappedAndSettle(engine, page as never);

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: 'Hello' });

    engine.dispose();
  });

  test('a local ref inside a template file resolves to that file, not the rendering frame', async () => {
    // The host page defines its own `inner`; the shared file's `card`
    // template references `#/block/inner`. That ref means the shared file's
    // own `inner` — the host page's must not shadow it.
    const frameDocument = MergedDocument.fromText(
      pageDocumentKind,
      `{
  "templates": {
    "blocks": {
      "inner": { "reference": { "@block/text": { "text": "host inner" } } }
    }
  },
  "page": { "@block/use": "@frames/shared.templates.json#/block/card" }
}`,
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    const templatesDocument = MergedDocument.fromText(
      templatesDocumentKind,
      `{
  "templates": {
    "blocks": {
      "card": { "reference": { "@block/use": "#/block/inner" } },
      "inner": { "reference": { "@block/text": { "text": "shared inner" } } }
    }
  }
}`,
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );

    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({
        document: frameDocument,
        contextDocuments: [
          contextDocument(
            '@frames/shared.templates.json',
            templatesDocument.definition.templates,
            templatesDocument,
          ),
        ],
      }),
    );
    const page = frameDocument.definition.page as AbstractBlock;
    const snapshot = await renderUnwrappedAndSettle(engine, page as never);

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ text: 'shared inner' });

    engine.dispose();
  });

  test('an id names the use site, so the same template can be instantiated twice', async () => {
    const document = createDocumentWithTemplates({
      blocks: {
        greet: {
          partial: {
            parameters: { type: 'object', properties: { name: { type: 'string' } } },
            template: { '@block/text': { text: { '@expr/get_context': 'name' } } },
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

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/fragment': [
        { '@block/use': { ref: '#/block/greet', params: { name: 'Alice' }, id: 'greet_alice' } },
        { '@block/use': { ref: '#/block/greet', params: { name: 'Bob' }, id: 'greet_bob' } },
      ],
    } as AbstractBlock);

    expect(snapshot.errorCount).toBe(0);
    expect(engine.listNodeIds().sort()).toEqual(['greet_alice', 'greet_bob']);
    expect(engine.getNodeById('greet_alice')?.identity.type).toBe('@block/use');

    engine.dispose();
  });

  test('a subject passed as a param stays writable inside the template', async () => {
    // Params reach the template as a `@block/context` extend, so a param whose
    // expression compiles to a `Subject` has to arrive as that same Subject —
    // otherwise a template can only ever read a control's binding, never own
    // it, and every state-driven control has to be authored inline.
    const document = createDocumentWithTemplates({
      blocks: {
        toggle: {
          partial: {
            parameters: { type: 'object', properties: { flag: {} } },
            template: {
              '@block/checkbox': {
                title: 'Templated',
                checked: { '@expr/context_state': 'flag' },
              },
            },
          },
        },
      },
    });

    const subject$ = new BehaviorSubject(false);
    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document }),
    );
    engine.getRootContext().set('outer', subject$);

    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/use': {
        ref: '#/block/toggle',
        params: { flag: { '@expr/context_state': 'outer' } },
      },
    });

    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root?.props).toMatchObject({ checked: false });
    expect(typeof snapshot.root?.props?.setChecked).toBe('function');

    (snapshot.root!.props!.setChecked as (next: boolean) => void)(true);
    expect(subject$.value).toBe(true);

    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root?.props).toMatchObject({ checked: true });

    // ...and the binding still flows the other way.
    subject$.next(false);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root?.props).toMatchObject({ checked: false });

    engine.dispose();
  });
});
