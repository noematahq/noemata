import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { BlockDrawerSubjectError } from './drawer_errors.ts';

function drawerBlock(subject$: BehaviorSubject<boolean>): Block {
  return {
    '@block/drawer': [
      { '@expr/raw': subject$ },
      { title: 'Settings', '@block/text': 'Inside drawer' },
    ],
  };
}

describe('@block/drawer', () => {
  test('produces a closed drawer with no body when the subject starts false', async () => {
    const engine = await createTestEngine();
    const subject$ = new BehaviorSubject<boolean>(false);
    const snapshot = await renderAndSettle(engine, drawerBlock(subject$));

    const root = snapshot.root!;
    expect(root.type).toBe('@element/drawer');

    const props = root.props as Record<string, unknown> & {
      children?: unknown;
    };
    expect(props.size).toBe('md');
    expect(props.open).toBe(false);
    expect(typeof props.setOpen).toBe('function');
    expect(typeof props.id).toBe('string');
    expect(props.children).toBeUndefined();
    engine.dispose();
  });

  test('opens and reduces the body when the subject emits true', async () => {
    const engine = await createTestEngine();
    const subject$ = new BehaviorSubject<boolean>(false);
    const block = drawerBlock(subject$);

    await renderAndSettle(engine, block);
    subject$.next(true);

    const updated = await renderAndSettle(engine, block);
    const props = updated.root!.props as Record<string, unknown> & {
      children: Record<string, unknown>;
    };
    expect(props.open).toBe(true);

    const { title, body } = props.children as Record<
      string,
      { type: string; props: Record<string, unknown> }
    >;
    expect(title.props).toMatchObject({ text: 'Settings', size: 'lg', weight: 'semibold' });
    expect(body.type).toBe('@element/text');
    expect(body.props.text).toBe('Inside drawer');
    engine.dispose();
  });

  test('writes false to the subject when setOpen(false) is called', async () => {
    const engine = await createTestEngine();
    const subject$ = new BehaviorSubject<boolean>(true);
    const block = drawerBlock(subject$);

    const opened = await renderAndSettle(engine, block);
    const setOpen = (opened.root!.props as { setOpen: (v: boolean) => void }).setOpen;
    setOpen(false);

    expect(subject$.value).toBe(false);
    const closed = await renderAndSettle(engine, block);
    expect((closed.root!.props as { open: boolean }).open).toBe(false);
    engine.dispose();
  });

  test('reflects expressible title/description/size', async () => {
    const engine = await createTestEngine();
    const subject$ = new BehaviorSubject<boolean>(true);
    const snapshot = await renderAndSettle(engine, {
      '@block/drawer': [
        { '@expr/raw': subject$ },
        {
          title: { '@expr/literal': 'Filters' },
          description: { '@expr/literal': 'Refine results' },
          size: { '@expr/literal': 'lg' },
          '@block/text': 'body',
        },
      ],
    });
    const props = snapshot.root!.props as Record<string, unknown> & {
      children: Record<string, { props: Record<string, unknown> }>;
    };
    expect(props.children.title.props.text).toBe('Filters');
    expect(props.children.description.props).toMatchObject({
      text: 'Refine results',
      color: 'muted',
    });
    expect(props.size).toBe('lg');
    engine.dispose();
  });

  test('supports body provided via the explicit `block` slot', async () => {
    const engine = await createTestEngine();
    const subject$ = new BehaviorSubject<boolean>(true);
    const snapshot = await renderAndSettle(engine, {
      '@block/drawer': [
        { '@expr/raw': subject$ },
        { title: 'Settings', block: { '@block/text': 'explicit-body' } },
      ],
    });
    const body = (snapshot.root!.props as { children: { body: { props: { text: string } } } })
      .children.body;
    expect(body.props.text).toBe('explicit-body');
    engine.dispose();
  });

  test('rejects an expression that does not compile to a BehaviorSubject', async () => {
    const onError = vi.fn();
    const engine = await createTestEngine(undefined, undefined, onError);
    const snapshot = await renderAndSettle(engine, {
      '@block/drawer': [{ '@expr/literal': true }, { title: 'Settings', '@block/text': 'body' }],
    });
    expect(snapshot.errorCount).toBeGreaterThan(0);
    const root = snapshot.root!;
    expect(root.error).toBeDefined();
    expect(BlockDrawerSubjectError.is(root.error!.cause)).toBe(true);
    engine.dispose();
  });
});
