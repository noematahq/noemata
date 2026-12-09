import { BehaviorSubject, Observable, of, throwError } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import type { CommandRunEvent, CommandRunner } from '../../../../commands/command_runner.ts';
import { seedNotifications } from '../../../runtime/notifications.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

describe('@block/checkbox', () => {
  test('renders with literal title', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', new BehaviorSubject(false));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Accept terms',
        checked: { '@expr/context_state': 'checked' },
      },
    });

    expect(snapshot.root!.type).toBe('@element/checkbox');
    expect(snapshot.root!.props).toMatchObject({
      title: 'Accept terms',
      checked: false,
      display: 'checkbox',
      variant: 'secondary',
    });
    expect(typeof snapshot.root!.props!.setChecked).toBe('function');
    engine.dispose();
  });

  test('renders with expression title', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', new BehaviorSubject(false));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: { '@expr/literal': 'Dynamic label' },
        checked: { '@expr/context_state': 'checked' },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ title: 'Dynamic label' });
    engine.dispose();
  });

  test('reads checked from context binding', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', new BehaviorSubject(true));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Enable',
        checked: { '@expr/context_state': 'checked' },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ checked: true });
    engine.dispose();
  });

  test('setChecked triggers re-render', async () => {
    const subject$ = new BehaviorSubject(false);
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', subject$);
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Toggle me',
        checked: { '@expr/context_state': 'checked' },
      },
    });

    expect(snapshot.root!.props!.checked).toBe(false);

    subject$.next(true);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.checked).toBe(true);
    engine.dispose();
  });

  test('defaults checked to false when binding has undefined value', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', new BehaviorSubject(undefined));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': { title: 'Check', checked: { '@expr/context_state': 'checked' } },
    });

    expect(snapshot.root!.props!.checked).toBe(false);
    engine.dispose();
  });

  test('setChecked callback writes the bound subject and re-renders', async () => {
    const subject$ = new BehaviorSubject(false);
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', subject$);
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Accept',
        checked: { '@expr/context_state': 'checked' },
      },
    });
    expect(snapshot.root!.props!.checked).toBe(false);

    // Invoke the element's own setter (the two-way binding writeback path),
    // not an external subject.next — this is what the UI calls on click.
    (snapshot.root!.props!.setChecked as (next: boolean) => void)(true);
    expect(subject$.value).toBe(true);

    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root!.props!.checked).toBe(true);
    engine.dispose();
  });

  test('omitted checked defaults to local writable state', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': { title: 'Accept' },
    });

    expect(snapshot.root!.props!.checked).toBe(false);
    expect(typeof snapshot.root!.props!.setChecked).toBe('function');
    engine.dispose();
  });

  test('a literal checked is read-only (no setter)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': { title: 'Accept', checked: true },
    });

    expect(snapshot.root!.props!.checked).toBe(true);
    expect(snapshot.root!.props!.setChecked).toBeUndefined();
    engine.dispose();
  });

  test('a change trigger keeps read-only checked interactive and scopes the toggled value to the triggerable', async () => {
    const engine = await createTestEngine();
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Enabled',
        display: 'switch',
        checked: false,
        change: {
          '@block/drawer': {
            title: 'Change',
            '@block/text': {
              text: {
                '@expr/case': {
                  lookup: { from: { '@expr/get': 'checked' }, cases: { true: 'on', false: 'off' } },
                },
              },
            },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      checked: false,
      ariaHasPopup: 'dialog',
      ariaExpanded: false,
      children: [],
    });
    expect(typeof snapshot.root!.props!.setChecked).toBe('function');

    (snapshot.root!.props!.setChecked as (next: boolean) => void)(true);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props).toMatchObject({ checked: false, ariaExpanded: true });
    // The triggerable receives the toggled value through its context.
    const [drawer] = snapshot.root!.props!.children as Array<{
      type: string;
      props: { children: { body: { props: { text: string } } } };
    }>;
    expect(drawer!.type).toBe('@element/drawer');
    expect(drawer!.props.children.body.props.text).toBe('on');
    engine.dispose();
  });

  test('a change trigger writes a writable checked binding as well', async () => {
    const subject$ = new BehaviorSubject(false);
    const engine = await createTestEngine();
    engine.getRootContext().set('checked', subject$);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Enabled',
        checked: { '@expr/context_state': 'checked' },
        change: { '@block/drawer': { title: 'Change', '@block/text': 'body' } },
      },
    });

    (snapshot.root!.props!.setChecked as (next: boolean) => void)(true);
    expect(subject$.value).toBe(true);
    await engine.waitUntilSettled();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({
      checked: true,
      ariaExpanded: true,
    });
    engine.dispose();
  });

  test('passes display and variant through', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/checkbox': {
        title: 'Enabled',
        display: { '@expr/literal': 'switch' },
        variant: 'primary',
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      display: 'switch',
      variant: 'primary',
      checked: false,
    });
    engine.dispose();
  });

  test('an action change runs with the toggled value as checked', async () => {
    const notify = vi.fn();
    const engine = await createTestEngine();
    engine.getRootContext().set(
      'fail',
      throwError(() => new Error('cannot disable')),
    );
    seedNotifications(engine.getRootContext(), notify);
    const block = {
      '@block/checkbox': {
        title: 'Enabled',
        display: 'switch',
        checked: true,
        change: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'checked' },
              cases: { true: { '@expr/literal': 'on' }, false: { '@expr/get_context': 'fail' } },
            },
          },
        },
      },
    } as const;

    const snapshot = await renderUnwrappedAndSettle(engine, block);
    const setChecked = snapshot.root!.props!.setChecked as (next: boolean) => void;
    expect(snapshot.root!.props).toMatchObject({ busy: false, ariaExpanded: false, children: [] });

    setChecked(true);
    await engine.waitUntilSettled();
    expect(notify).not.toHaveBeenCalled();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({
      busy: false,
      checked: true,
    });

    setChecked(false);
    await engine.waitUntilSettled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({ message: 'cannot disable' });
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({
      busy: false,
      checked: true,
    });
    engine.dispose();
  });

  test('a change while a command runs cancels it and runs with the new value', async () => {
    const runs: Array<{ args: Record<string, unknown>; closed: boolean }> = [];
    // Disabling never completes; enabling completes at once, so the engine
    // settles only once the pending disable run is unsubscribed.
    const runner: CommandRunner = {
      run: (_command, args) =>
        args['value'] === true
          ? of<CommandRunEvent>({ outcome: undefined })
          : new Observable<CommandRunEvent>(() => {
              const run = { args, closed: false };
              runs.push(run);
              return () => {
                run.closed = true;
              };
            }),
    };
    const runtime = createMockFrameRuntime();
    const engine = await createTestEngine(undefined, undefined, undefined, runtime, {
      ...frameRuntimeResolver(runtime),
      commands: runner,
    });
    const block = {
      '@block/checkbox': {
        title: 'Enabled',
        display: 'switch',
        checked: true,
        change: { '@expr/command': { 'workflow/enable': { value: { '@expr/get': 'checked' } } } },
      },
    } as const;

    const snapshot = await renderUnwrappedAndSettle(engine, block);
    const setChecked = snapshot.root!.props!.setChecked as (next: boolean) => void;

    setChecked(false);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs).toEqual([{ args: { value: false }, closed: false }]);

    setChecked(true);
    await engine.waitUntilSettled();
    expect(runs).toEqual([{ args: { value: false }, closed: true }]);
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ busy: false, children: [] });
    engine.dispose();
  });
});
