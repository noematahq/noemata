import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { createTestEngine, renderAndSettle } from '../../nodes/testing/create_test_engine.ts';
import type { Reducer } from '../reducer.ts';
import { elementResult } from '../reducer.ts';
import { useSubject$ } from './use_subject.ts';

const KEY = '_test_subject';

/** A reducer that surfaces the resolved subject (or `undefined`) in its props. */
function subjectProbeReducer(): Reducer {
  return {
    reduce(): ReturnType<Reducer['reduce']> {
      const subject$ = useSubject$<number>(KEY);
      return elementResult({
        '@element/test': { subject: subject$ },
      } as unknown as AbstractElement);
    },
  };
}

describe('useSubject$', () => {
  test('returns undefined when the key is absent', async () => {
    const engine = await createTestEngine({ '@block/test': subjectProbeReducer() });
    const snapshot = await renderAndSettle(engine, { '@block/test': {} });

    expect(snapshot.root!.props!.subject).toBeUndefined();
    engine.dispose();
  });

  test('returns the exact writable Subject backing the binding', async () => {
    const engine = await createTestEngine({ '@block/test': subjectProbeReducer() });
    const mine = new BehaviorSubject(42);
    engine.getRootContext().set(KEY, mine);

    const snapshot = await renderAndSettle(engine, { '@block/test': {} });

    // The same instance — so a writer can `.next()` it and reach every reader.
    expect(snapshot.root!.props!.subject).toBe(mine);
    engine.dispose();
  });
});
