import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, test } from 'vitest';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

describe('@block/switch', () => {
  test('renders segments in authored order and reflects the bound value', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('traces_mode', new BehaviorSubject('Recent'));

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/switch': {
        traces_mode: { Recent: 'Recent', Slowest: 'Slowest', Errors: 'Errors' },
      },
    });

    expect(snapshot.root!.type).toBe('@element/switch');
    expect(snapshot.root!.props).toMatchObject({
      selected: 'Recent',
      cases: [
        { value: 'Recent', label: 'Recent' },
        { value: 'Slowest', label: 'Slowest' },
        { value: 'Errors', label: 'Errors' },
      ],
    });
    expect(typeof snapshot.root!.props!.setSelected).toBe('function');
    engine.dispose();
  });

  test('resolves expression labels', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('unit', new BehaviorSubject('bytes'));

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/switch': {
        unit: {
          bytes: { '@expr/literal': 'Bytes' },
          bits: { '@expr/literal': 'Bits' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      selected: 'bytes',
      cases: [
        { value: 'bytes', label: 'Bytes' },
        { value: 'bits', label: 'Bits' },
      ],
    });
    engine.dispose();
  });

  test('reactively updates selected on binding change', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('mode', new BehaviorSubject('a'));

    await renderUnwrappedAndSettle(engine, {
      '@block/switch': { mode: { a: 'A', b: 'B' } },
    });

    engine.getRootContext().setBindingValue('mode', 'b');
    await engine.waitUntilSettled();
    const snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root!.props).toMatchObject({ selected: 'b' });
    engine.dispose();
  });

  test('setSelected writes the bound subject and re-renders', async () => {
    const subject$ = new BehaviorSubject('a');
    const engine = await createTestEngine();
    engine.getRootContext().set('mode', subject$);

    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/switch': { mode: { a: 'A', b: 'B' } },
    });
    expect(snapshot.root!.props!.selected).toBe('a');

    // Invoke the element's own setter (the two-way binding writeback path).
    (snapshot.root!.props!.setSelected as (next: string) => void)('b');
    expect(subject$.value).toBe('b');

    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root!.props!.selected).toBe('b');
    engine.dispose();
  });

  test('selected is empty when the bound slot holds no value', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('mode', new BehaviorSubject(undefined));

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/switch': { mode: { a: 'A', b: 'B' } },
    });

    expect(snapshot.root!.props!.selected).toBe('');
    engine.dispose();
  });

  /**
   * A case's index is reused by whatever segment moves into it, so the label
   * expressions must be keyed by identity: dropping the first case has to
   * drop its compiler state with it, not hand it to the survivor.
   */
  test('drops the compiler state of a removed case', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('unit', new BehaviorSubject('bits'));

    expect(
      (
        await renderUnwrappedAndSettle(engine, {
          '@block/switch': {
            unit: { bytes: { '@expr/state': 'Bytes' }, bits: { '@expr/state': 'Bits' } },
          },
        })
      ).root!.props,
    ).toMatchObject({ cases: [{ label: 'Bytes' }, { label: 'Bits' }] });

    expect(
      (
        await renderUnwrappedAndSettle(engine, {
          '@block/switch': { unit: { bits: { '@expr/state': 'Bits' } } },
        })
      ).root!.props,
    ).toMatchObject({ cases: [{ value: 'bits', label: 'Bits' }] });
    engine.dispose();
  });

  test('a non-writable slot disables the control (no setter)', async () => {
    const engine = await createTestEngine();
    // A plain Observable (not a writable Subject) → the binding is read-only.
    engine.getRootContext().set('mode', of('a'));

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/switch': { mode: { a: 'A', b: 'B' } },
    });

    expect(snapshot.root!.props!.selected).toBe('a');
    expect(snapshot.root!.props!.setSelected).toBeUndefined();
    engine.dispose();
  });
});
