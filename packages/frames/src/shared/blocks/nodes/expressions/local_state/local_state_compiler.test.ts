import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { BehaviorSubject, type Subject } from 'rxjs';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { StateEnvironmentContext } from '../../../runtime/state/state_environment.ts';
import { createMemoryStateEnvironment } from '../../../runtime/state/memory_state_environment.ts';
import { localStorageStore } from '../../../runtime/state/local_storage_store.ts';
import { frameDocumentKind } from '../../../../document/frame_document_kind.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import type { Reducer } from '../../../runtime/reducer.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { useSubject$ } from '../../../runtime/hooks/use_subject.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';
import LocalStateExpression from './local_state_compiler.ts';

// @vitest-environment jsdom

// A runtime whose canonical frame id is `svc`, so keys scope to `frame/svc:…`.
function svcRuntime() {
  const document = MergedDocument.fromText(
    frameDocumentKind,
    JSON.stringify({ title: '', view: { tables: {} }, page: {} }),
    { path: '@frames/svc.frame.json', cached: testInterning.cached },
  );
  return createMockFrameRuntime({ document });
}

const scoped = (key: string) => `frame/svc:${key}`;
const peek = (key: string) => localStorageStore.get<unknown>(key, () => undefined);

beforeEach(() => {
  localStorage.clear();
  localStorageStore.clearCache();
});
afterEach(() => {
  localStorage.clear();
  localStorageStore.clearCache();
});

describe('@expr/local_state', () => {
  test('scopes to the frame the declaring context borrows, not the enclosing one', async () => {
    // The frame comes from the context the compiler was handed. Reading it
    // through a hook would resolve the node's scope, so two blocks borrowing
    // two different frames on one page would collide on a single storage key.
    const embedded = createMockFrameRuntime({
      document: MergedDocument.fromText(
        frameDocumentKind,
        JSON.stringify({ title: '', view: { tables: {} }, page: {} }),
        { path: '@frames/embedded.frame.json', cached: testInterning.cached },
      ),
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      svcRuntime(),
      frameRuntimeResolver(embedded),
    );

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'root',
        frame: { route: 'embedded' },
        extend: { open: { '@expr/local_state': { key: 'sidebar_open', defaults: false } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{open}}' } } },
      },
    });

    engine.getContextById('root').setBindingValue('open', true);
    await engine.waitUntilSettled();

    expect(peek('frame/embedded:sidebar_open')).toBe(true);
    expect(peek(scoped('sidebar_open'))).toBeUndefined();
    engine.dispose();
  });

  test('shares an id across frames under an unscoped storage key', async () => {
    const tree = {
      '@block/context': {
        id: 'root',
        extend: { cpu: { '@expr/local_state': { id: 'load_cpu', defaults: true } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{cpu}}' } } },
      },
    };
    const writer = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    await renderAndSettle(writer, tree);
    writer.getContextById('root').setBindingValue('cpu', false);
    await writer.waitUntilSettled();
    writer.dispose();

    const other = createMockFrameRuntime({
      document: MergedDocument.fromText(
        frameDocumentKind,
        JSON.stringify({ title: '', view: { tables: {} }, page: {} }),
        { path: '@frames/other.frame.json', cached: testInterning.cached },
      ),
    });
    const reader = await createTestEngine(undefined, undefined, undefined, other);
    const snapshot = await renderAndSettle(reader, tree);
    expect({
      text: snapshot.root!.props!.text,
      stored: peek('id/load_cpu'),
      scoped: peek(scoped('load_cpu')),
    }).toEqual({ text: 'false', stored: false, scoped: undefined });
    reader.dispose();
  });

  test('persists into a frame-scoped storage key', async () => {
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    await renderAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: { open: { '@expr/local_state': { key: 'sidebar_open', defaults: false } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{open}}' } } },
      },
    });

    engine.getContextById('root').setBindingValue('open', true);
    await engine.waitUntilSettled();

    expect(engine.buildSnapshot().root!.props).toMatchObject({ text: 'true' });
    expect(peek(scoped('sidebar_open'))).toBe(true);
    engine.dispose();
  });

  test('seeds from storage when present', async () => {
    localStorageStore.set(scoped('tab'), 'logs');
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { tab: { '@expr/local_state': { key: 'tab', defaults: 'overview' } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{tab}}' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'logs' });
    engine.dispose();
  });

  test('keeps the default absent from storage', async () => {
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    await renderAndSettle(engine, {
      '@block/context': {
        extend: { tab: { '@expr/local_state': { key: 'tab', defaults: 'overview' } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{tab}}' } } },
      },
    });
    expect(peek(scoped('tab'))).toBeUndefined();
    engine.dispose();
  });

  test('rejects a stored value that fails the optional schema', async () => {
    localStorageStore.set(scoped('tab'), 123); // wrong type for the declared schema
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          tab: {
            '@expr/local_state': { key: 'tab', schema: { type: 'string' }, defaults: 'overview' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{tab}}' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'overview' });
    engine.dispose();
  });

  test('keeps its binding when the default changes under a recompile', async () => {
    const captured: { subject: Subject<unknown> | undefined } = { subject: undefined };
    const probe: Reducer = {
      reduce(): ReturnType<Reducer['reduce']> {
        captured.subject = useSubject$<unknown>('tab');
        return elementResult({ '@element/test': {} } as unknown as AbstractElement);
      },
    };

    // `marker` only exists to change the `extend` map's identity, which is what
    // forces the entry to recompile — the point at which a changed `defaults`
    // could re-seed.
    const tree = (marker: number) => ({
      '@block/context': {
        id: 'outer',
        extend: { seed: { '@expr/state': 'overview' } },
        block: {
          '@block/context': {
            id: 'inner',
            extend: {
              tab: {
                '@expr/local_state': { key: 'tab', defaults: { '@expr/get_context': 'seed' } },
              },
              marker: { '@expr/literal': marker },
            },
            block: { '@block/probe': {} },
          },
        },
      },
    });

    const engine = await createTestEngine(
      { '@block/probe': probe },
      undefined,
      undefined,
      svcRuntime(),
    );
    engine.render(tree(1));
    await engine.waitUntilSettled();

    const handedOut = captured.subject;
    expect(handedOut).toBeDefined();

    engine.getContextById('outer').setBindingValue('seed', 'logs');
    engine.render(tree(2));
    await engine.waitUntilSettled();

    // The subject handed to consumers must still BE the binding: a re-seeded
    // one leaves every setter already given out writing into an orphan.
    handedOut!.next('written');
    await engine.waitUntilSettled();

    expect(peek(scoped('tab'))).toBe('written');
    engine.dispose();
  });

  test('rebinds consumers when the key changes', async () => {
    // A changed key is a different binding: the entry recompiles, seeds a fresh
    // subject from the new key's storage, and consumers must follow it there.
    localStorageStore.set(scoped('second'), 'from-second');
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    const tree = (key: string) => ({
      '@block/context': {
        extend: { tab: { '@expr/local_state': { key, defaults: 'overview' } } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{tab}}' } } },
      },
    });

    engine.render(tree('first'));
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.props).toMatchObject({ text: 'overview' });

    engine.render(tree('second'));
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.props).toMatchObject({ text: 'from-second' });

    engine.dispose();
  });

  test('an @expr/context_state mirror follows the rebind', async () => {
    // The mirror peeks the slot's subject. `context.get` hands back a
    // ReplaySubject whose identity never changes, so a mirror memoized on that
    // alone keeps the subject it saw first — reading stale values and writing
    // into one the binding no longer uses.
    localStorageStore.set(scoped('second'), 'from-second');
    const engine = await createTestEngine(undefined, undefined, undefined, svcRuntime());
    const tree = (key: string) => ({
      '@block/context': {
        extend: {
          tab: { '@expr/local_state': { key, defaults: 'overview' } },
          mirror: { '@expr/context_state': 'tab' },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': 'tab={{tab}} mirror={{mirror}}' } },
        },
      },
    });

    engine.render(tree('first'));
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.props).toMatchObject({
      text: 'tab=overview mirror=overview',
    });

    engine.render(tree('second'));
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.props).toMatchObject({
      text: 'tab=from-second mirror=from-second',
    });

    engine.dispose();
  });
});

describe('@expr/local_state instance', () => {
  test('binds one subject to the storage key of its latest input and detaches on dispose', async () => {
    const { env, context } = await createInstanceEnv([]);
    const media = createMemoryStateEnvironment({ local: { second: 'stored' } });
    context.set(StateEnvironmentContext, new BehaviorSubject(media));
    const stored = (key: string) => media.localState.get<unknown>(key, () => undefined);

    const instance = new LocalStateExpression(env);
    instance.next({ key: 'first', defaults: 'fallback' });
    const subject = instance.output$;
    const seeded = subject.value;
    subject.next('written');

    instance.next({ key: 'second', defaults: 'fallback' });
    const rebound = subject.value;
    subject.next('again');

    instance.dispose();
    subject.next('after dispose');

    expect({
      seeded,
      rebound,
      same: instance.output$ === subject,
      first: stored('first'),
      second: stored('second'),
    }).toEqual({
      seeded: 'fallback',
      rebound: 'stored',
      same: true,
      first: 'written',
      second: 'again',
    });
  });

  test('applies changed authored defaults while the storage key holds no value', async () => {
    const { env, context } = await createInstanceEnv([]);
    const media = createMemoryStateEnvironment({});
    context.set(StateEnvironmentContext, new BehaviorSubject(media));

    const instance = new LocalStateExpression(env);
    instance.next({ key: 'k', defaults: 'one' });
    const subject = instance.output$;
    // Equal JSON in a new input keeps the binding.
    instance.next({ key: 'k', defaults: 'one' });
    const unchanged = subject.value;
    instance.next({ key: 'k', defaults: 'two' });
    const defaulted = subject.value;
    subject.next('written');
    instance.next({ key: 'k', defaults: 'three' });

    expect({
      unchanged,
      defaulted,
      stored: subject.value,
      same: instance.output$ === subject,
    }).toEqual({ unchanged: 'one', defaulted: 'two', stored: 'written', same: true });
    instance.dispose();
  });
});
