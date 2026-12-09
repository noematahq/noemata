import { Subject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import type { BlockDrawerTriggerable } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import { seedNotifications } from '../../../runtime/notifications.ts';
import type { RuntimeError } from '../../../runtime/engine_errors.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const DEMO_CLICK: BlockDrawerTriggerable = {
  '@block/drawer': { title: 'Demo', '@block/text': 'demo body' },
};

const DEFAULTS = {
  title: '',
  size: 'sm',
  variant: 'secondary',
  color: 'default',
  disabled: false,
  busy: false,
  ariaHasPopup: 'dialog',
  ariaExpanded: false,
};

/**
 * Strips dynamic fields (`onClick`, the children an activation mounts) from a
 * button element's props so the static surface can be compared with
 * `.toEqual()`. Nothing is mounted before a click.
 */
function stripDynamic(props: unknown): Record<string, unknown> {
  const { onClick, children, ...rest } = props as { onClick: unknown; children: unknown } & Record<
    string,
    unknown
  >;
  expect(typeof onClick).toBe('function');
  expect(Array.isArray(children)).toBe(true);
  expect((children as unknown[]).length).toBe(0);
  return rest;
}

describe('@block/button', () => {
  test('renders object props with literal values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/button': {
        title: 'Delete',
        size: 'lg',
        variant: 'primary',
        color: 'inverted',
        background: 'error',
        disabled: true,
        icon: { icon_type: 'trash-2', position: 'after' },
        click: DEMO_CLICK,
      },
    });
    expect(stripDynamic(snapshot.root!.props)).toEqual({
      title: 'Delete',
      size: 'lg',
      variant: 'primary',
      color: 'inverted',
      background: 'error',
      disabled: true,
      busy: false,
      icon: { iconType: 'trash-2', position: 'after' },
      ariaHasPopup: 'dialog',
      ariaExpanded: false,
    });
    engine.dispose();
  });

  test('resolves disabled expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/button': {
        title: 'Submit',
        disabled: { '@expr/literal': true },
        click: DEMO_CLICK,
      },
    });
    expect(stripDynamic(snapshot.root!.props)).toEqual({
      ...DEFAULTS,
      title: 'Submit',
      disabled: true,
    });
    engine.dispose();
  });

  test('resolves a variant expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/button': {
        title: 'Save',
        variant: { '@expr/literal': 'primary' },
        click: DEMO_CLICK,
      },
    });
    expect(stripDynamic(snapshot.root!.props)).toEqual({
      ...DEFAULTS,
      title: 'Save',
      variant: 'primary',
    });
    engine.dispose();
  });

  test('uses defaults for optional props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/button': { title: 'Just a title', click: DEMO_CLICK },
    });
    expect(stripDynamic(snapshot.root!.props)).toEqual({ ...DEFAULTS, title: 'Just a title' });
    engine.dispose();
  });

  test('opens the embedded drawer when the button is clicked', async () => {
    const engine = await createTestEngine();
    const block = { '@block/button': { title: 'Open', click: DEMO_CLICK } } as const;

    const initial = await renderAndSettle(engine, block);
    const initialProps = initial.root!.props as {
      onClick: () => void;
      ariaExpanded: boolean;
      children: Array<{ type: string; props: { open: boolean } }>;
    };
    expect(initialProps.ariaExpanded).toBe(false);
    expect(initialProps.children).toEqual([]);

    initialProps.onClick();

    const opened = await renderAndSettle(engine, block);
    const openedProps = opened.root!.props as {
      ariaExpanded: boolean;
      children: Array<{ type: string; props: { open: boolean } }>;
    };
    expect(openedProps.ariaExpanded).toBe(true);
    expect(openedProps.children[0]!.type).toBe('@element/drawer');
    expect(openedProps.children[0]!.props.open).toBe(true);
    engine.dispose();
  });

  test('an action click is busy until the expression settles', async () => {
    const slow$ = new Subject<number>();
    const engine = await createTestEngine();
    engine.getRootContext().set('slow', slow$);
    const block = {
      '@block/button': { title: 'Run', click: { '@expr/get_context': 'slow' } },
    } as const;

    const initial = await renderAndSettle(engine, block);
    const initialProps = initial.root!.props as { onClick: () => void; busy: boolean };
    expect(initialProps.busy).toBe(false);
    expect(initial.root!.props!.ariaHasPopup).toBeUndefined();

    initialProps.onClick();
    await engine.waitUntilSettled();
    // The action node suspends while its expression is pending, so the
    // snapshot carries no child yet.
    expect(engine.buildSnapshot().root!.props).toMatchObject({ busy: true });

    slow$.next(1);
    await engine.waitUntilSettled();
    const finished = engine.buildSnapshot().root!.props as { busy: boolean; children: unknown[] };
    expect(finished.busy).toBe(false);
    expect(finished.children).toEqual([]);
    engine.dispose();
  });

  test('a failed action notifies the host and ends the activation', async () => {
    const slow$ = new Subject<number>();
    const notify = vi.fn();
    const onError = vi.fn();
    const engine = await createTestEngine(undefined, undefined, onError);
    engine.getRootContext().set('slow', slow$);
    seedNotifications(engine.getRootContext(), notify);
    const block = {
      '@block/button': { title: 'Run', click: { '@expr/get_context': 'slow' } },
    } as const;

    const initial = await renderAndSettle(engine, block);
    (initial.root!.props as { onClick: () => void }).onClick();
    await engine.waitUntilSettled();

    slow$.error(new Error('boom'));
    await engine.waitUntilSettled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({ level: 'error', message: 'boom' });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(engine.buildSnapshot().root!.props).toMatchObject({ busy: false, children: [] });
    engine.dispose();
  });

  test('a failed command notifies, ends the activation, and reaches the engine as the button', async () => {
    const notify = vi.fn();
    const errors: RuntimeError[] = [];
    const engine = await createTestEngine(undefined, undefined, (error: RuntimeError) =>
      errors.push(error),
    );
    seedNotifications(engine.getRootContext(), notify);
    // The test resolver's mock runner rejects every command.
    const block = {
      '@block/button': { title: 'Run', click: { '@expr/command': { 'workflow/list': {} } } },
    } as const;

    const initial = await renderAndSettle(engine, block);
    (initial.root!.props as { onClick: () => void }).onClick();
    await engine.waitUntilSettled();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({
      message:
        'This test\'s frame resolver runs no commands; pass a recording runner to run "workflow/list".',
    });
    expect(errors.map((error) => Object.keys(error.node ?? {}))).toEqual([['@block/button']]);
    expect(engine.buildSnapshot().root!.props).toMatchObject({ busy: false, children: [] });
    engine.dispose();
  });

  test('a compile failure notifies and ends the activation', async () => {
    const notify = vi.fn();
    const onError = vi.fn();
    const engine = await createTestEngine(undefined, undefined, onError);
    seedNotifications(engine.getRootContext(), notify);
    const block = {
      '@block/button': { title: 'Run', click: { '@expr/no_such_expression': {} } },
    } as const;

    const initial = await renderAndSettle(engine, block);
    (initial.root!.props as { onClick: () => void }).onClick();
    await engine.waitUntilSettled();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(engine.buildSnapshot().root!.props).toMatchObject({ busy: false, children: [] });
    engine.dispose();
  });
});
