import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { pageDocumentKind } from '../../../document/page_document_kind.ts';
import { createMockFrameRuntime } from '../../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../nodes/testing/create_test_engine.ts';
import type { Reducer } from '../reducer.ts';
import { elementResult } from '../reducer.ts';
import { documentFromDefinition } from '../../../testing/document_from_definition.ts';
import { useBindableState } from './use_bindable_state.ts';

/**
 * A test block that resolves a `selected` prop through `useBindableState`
 * and surfaces `value` + whether it is writable (`canWrite`) on its
 * element so snapshots can assert on them. The setter is captured for
 * tests that exercise writes.
 */
function createReducer(
  fallbackSeed: boolean | undefined,
  onSetter: (setter: ((next: boolean) => void) | undefined) => void,
): Reducer<{ selected?: Expressible<boolean> }> {
  return {
    reduce(props) {
      const [value, setter] = useBindableState<boolean>(props.selected, fallbackSeed);
      onSetter(setter);
      return elementResult({
        '@element/test': { value, canWrite: setter !== undefined },
      } as unknown as AbstractElement);
    },
  };
}

describe('useBindableState', () => {
  test('omitted prop defaults to writable in-memory state seeded from fallback', async () => {
    let setter: ((next: boolean) => void) | undefined;
    const engine = await createTestEngine({
      '@block/test': createReducer(false, (s) => (setter = s)),
    });

    let snapshot = await renderAndSettle(engine, { '@block/test': {} });
    expect(snapshot.root!.props).toMatchObject({ value: false, canWrite: true });

    setter!(true);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toMatchObject({ value: true, canWrite: true });

    engine.dispose();
  });

  test('a literal value is read-only (no setter)', async () => {
    const engine = await createTestEngine({
      '@block/test': createReducer(false, () => {}),
    });

    const snapshot = await renderAndSettle(engine, { '@block/test': { selected: true } });
    expect(snapshot.root!.props).toMatchObject({ value: true, canWrite: false });

    engine.dispose();
  });

  test('an @expr/state expression is writable', async () => {
    let setter: ((next: boolean) => void) | undefined;
    const engine = await createTestEngine({
      '@block/test': createReducer(undefined, (s) => (setter = s)),
    });

    let snapshot = await renderAndSettle(engine, {
      '@block/test': { selected: { '@expr/state': true } },
    });
    expect(snapshot.root!.props).toMatchObject({ value: true, canWrite: true });

    setter!(false);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toMatchObject({ value: false, canWrite: true });

    engine.dispose();
  });

  test('an @expr/context_state binds to a shared slot and reflects external writes', async () => {
    const shared$ = new BehaviorSubject(false);
    let setter: ((next: boolean) => void) | undefined;
    const engine = await createTestEngine({
      '@block/test': createReducer(undefined, (s) => (setter = s)),
    });
    engine.getRootContext().set('shared', shared$);

    let snapshot = await renderAndSettle(engine, {
      '@block/test': { selected: { '@expr/context_state': 'shared' } },
    });
    expect(snapshot.root!.props).toMatchObject({ value: false, canWrite: true });

    // External write to the shared subject flows into the control.
    shared$.next(true);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toMatchObject({ value: true, canWrite: true });

    // The control's setter writes back to the same shared subject.
    setter!(false);
    await engine.waitUntilSettled();
    expect(shared$.value).toBe(false);

    engine.dispose();
  });
});

test.each(['reference', 'partial'] as const)(
  'a %s template preserves a writable result',
  async (kind) => {
    const document = documentFromDefinition(
      pageDocumentKind,
      {
        title: 'Test',
        page: { '@block/fragment': null },
        templates: {
          expressions: {
            shared:
              kind === 'reference'
                ? { reference: { '@expr/context_state': 'shared' } }
                : {
                    partial: {
                      parameters: { type: 'object', properties: { value: { type: 'boolean' } } },
                      template: { '@expr/context_state': 'value' },
                    },
                  },
          },
        },
      },
      { path: '@frames/test.page.json' },
    );
    const shared = new BehaviorSubject(false);
    let setter: ((next: boolean) => void) | undefined;
    const engine = await createTestEngine(
      {
        '@block/test': createReducer(undefined, (next) => {
          setter = next;
        }),
      },
      undefined,
      undefined,
      createMockFrameRuntime({ document }),
    );
    engine.getRootContext().set('shared', shared);
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/test': {
          selected: {
            '@expr/use':
              kind === 'reference'
                ? '#shared'
                : {
                    ref: '#shared',
                    params: { value: { '@expr/context_state': 'shared' } },
                  },
          },
        },
      });
      expect(snapshot.root?.props).toMatchObject({ value: false, canWrite: true });
      setter!(true);
      await engine.waitUntilSettled();
      expect({ shared: shared.value, props: engine.buildSnapshot().root?.props }).toMatchObject({
        shared: true,
        props: { value: true, canWrite: true },
      });
      shared.next(false);
      await engine.waitUntilSettled();
      expect(engine.buildSnapshot().root?.props).toMatchObject({ value: false, canWrite: true });
    } finally {
      engine.dispose();
    }
  },
);
