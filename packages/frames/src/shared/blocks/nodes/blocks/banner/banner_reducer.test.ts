import { describe, expect, test } from 'vitest';
import type { BlockDrawerTriggerable } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import type { BlockBannerInput } from '@noemata/frames-schema/blocks/nodes/blocks/banner/banner_schema.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const DEMO_CLICK: BlockDrawerTriggerable = {
  '@block/drawer': { title: 'Demo', '@block/text': 'demo body' },
};

const RESUME_BUTTON = { '@block/button': { title: 'Resume', click: DEMO_CLICK } };

/**
 * Serializes the element tree below the banner box: each node becomes its
 * element type without the `@element/` prefix, text elements become their
 * text, and containers become `[type, ...children]`.
 */
function outline(node: SnapshotNode): unknown {
  const type = node.type.replace('@element/', '');
  const props = node.props ?? {};
  if (type === 'text') {
    return `text:${String(props.text)}`;
  }
  if (type === 'icon') {
    return `icon:${String(props.iconType)}`;
  }
  if (type === 'button') {
    return `button:${String(props.title)}`;
  }
  if (type === 'badge') {
    return `badge:${String(props.title)}`;
  }
  const children = props.children;
  if (Array.isArray(children)) {
    return [type, ...(children as SnapshotNode[]).map(outline)];
  }
  return type;
}

/** The first child of a container node. */
function firstChild(node: SnapshotNode): SnapshotNode {
  const children = node.props?.children;
  return (Array.isArray(children) ? children[0] : children) as SnapshotNode;
}

async function renderBanner(banner: BlockBannerInput) {
  const engine = await createTestEngine();
  const snapshot = await renderAndSettle(engine, { '@block/banner': banner });
  engine.dispose();
  const root = snapshot.root!;
  const { children, ...boxProps } = root.props!;
  return { root, type: root.type, boxProps, content: outline(children as SnapshotNode) };
}

describe('@block/banner', () => {
  test('renders a bordered note box on the neutral surface by default', async () => {
    const banner = await renderBanner({ '@block/text': 'Nothing is firing.' });
    expect(banner.type).toBe('@element/box');
    expect(banner.boxProps).toEqual({
      role: 'note',
      padding: 'md',
      backgroundColor: 'muted',
      border: true,
    });
    expect(banner.content).toEqual(['stack', ['stack', ['stack', 'text:Nothing is firing.']]]);
  });

  test('muted adds muted text; palette colors tint the box', async () => {
    const muted = await renderBanner({ color: 'muted', '@block/text': 'x' });
    expect(muted.boxProps).toMatchObject({ backgroundColor: 'muted', color: 'muted' });
    const warning = await renderBanner({ color: 'warning', '@block/text': 'x' });
    expect(warning.boxProps).toMatchObject({ backgroundColor: 'warning' });
    expect(warning.boxProps).not.toHaveProperty('color');
  });

  test('renders the icon, centered on the title line, before a column of title and body', async () => {
    const banner = await renderBanner({
      icon: { '@expr/literal': 'triangle-alert' },
      title: 'Paused',
      block: { '@block/text': 'Two workflows are paused.' },
    });
    expect(banner.content).toEqual([
      'stack',
      [
        'stack',
        ['stack', 'icon:triangle-alert'],
        ['stack', 'text:Paused', 'text:Two workflows are paused.'],
      ],
    ]);
    const iconBox = firstChild(firstChild(firstChild(banner.root)));
    expect({ height: iconBox.props?.height, alignItems: iconBox.props?.alignItems }).toEqual({
      height: '6r',
      alignItems: 'center',
    });
  });

  test('without a title, the icon sits at the top of the body', async () => {
    const banner = await renderBanner({ icon: 'info', '@block/text': 'x' });
    expect(banner.content).toEqual(['stack', ['stack', 'icon:info', ['stack', 'text:x']]]);
  });

  test('a title with its own style keeps that style over the banner default', async () => {
    const banner = await renderBanner({
      title: { text: 'New', weight: 'bold' },
      '@block/text': 'x',
    });
    expect(banner.content).toEqual(['stack', ['stack', ['stack', 'text:New', 'text:x']]]);
  });

  test('bare actions sit beside the text', async () => {
    const banner = await renderBanner({ actions: RESUME_BUTTON, '@block/text': 'Paused.' });
    expect(banner.content).toEqual([
      'stack',
      ['stack', ['stack', 'text:Paused.']],
      'button:Resume',
    ]);
  });

  test('bottom actions sit at the end of the text column', async () => {
    const banner = await renderBanner({
      actions: {
        block: { '@expr/literal': RESUME_BUTTON },
        align: { '@expr/literal': 'bottom' },
      },
      '@block/text': 'Paused.',
    });
    expect(banner.content).toEqual([
      'stack',
      ['stack', ['stack', 'text:Paused.', ['stack', 'button:Resume']]],
    ]);
  });
});
