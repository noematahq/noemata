// Runs under the default (node) vitest environment — no `window`, no
// `localStorage`. Proves the state expressions read and write through a seeded
// in-memory StateEnvironment, which is what makes headless frame rendering
// (online validation) able to set and inspect URL / localStorage state.
import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';

import { frameDocumentKind } from '../../../document/frame_document_kind.ts';
import { createMockFrameRuntime } from '../../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../nodes/testing/create_test_engine.ts';
import { MergedDocument } from '../../../document/merged_document.ts';
import { createMemoryStateEnvironment } from './memory_state_environment.ts';
import { seedStateEnvironment } from './seed_state_environment.ts';

/** A runtime whose canonical frame id is `svc`, scoping local keys to `frame/svc:…`. */
function svcRuntime() {
  const document = MergedDocument.fromText(
    frameDocumentKind,
    JSON.stringify({ title: '', view: { tables: {} }, page: {} }),
    { path: '@frames/svc.frame.json', cached: testInterning.cached },
  );
  return createMockFrameRuntime({ document });
}

describe('seeded StateEnvironment (headless)', () => {
  test('seeds @expr/url_state and @expr/local_state from the in-memory environment', async () => {
    const env = createMemoryStateEnvironment({
      url: { theme: 'dark' },
      local: { 'frame/svc:tab': 'logs' },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    seedStateEnvironment(engine.getRootContext(), env);

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
          tab: { '@expr/local_state': { key: 'tab', defaults: 'overview' } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}/{{tab}}' } } },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'dark/logs' });
    engine.dispose();
  });

  test('falls back to defaults when the environment is empty', async () => {
    const env = createMemoryStateEnvironment();
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    seedStateEnvironment(engine.getRootContext(), env);

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
          tab: { '@expr/local_state': { key: 'tab', defaults: 'overview' } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}/{{tab}}' } } },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'light/overview' });
    engine.dispose();
  });

  test('writes mirror back into the environment for inspection', async () => {
    const env = createMemoryStateEnvironment();
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    seedStateEnvironment(engine.getRootContext(), env);

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
          tab: { '@expr/local_state': { key: 'tab', defaults: 'overview' } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}/{{tab}}' } } },
      },
    });

    engine.getContextById('root').setBindingValue('theme', 'dark');
    engine.getContextById('root').setBindingValue('tab', 'logs');
    await engine.waitUntilSettled();

    expect(env.urlState.read(['theme'])).toEqual({ theme: 'dark' });
    expect(env.localState.get('frame/svc:tab', () => undefined)).toBe('logs');
    expect(engine.buildSnapshot().root!.props).toMatchObject({ text: 'dark/logs' });
    engine.dispose();
  });
});
