import { describe, expect, test } from 'vitest';
import {
  createTestEngine,
  renderAndSettle,
  serializeSnapshot,
} from '../../testing/create_test_engine.ts';

describe('@block/tooltip', () => {
  test('resolves content and passes an inline child block through', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tooltip': {
        content: 'What the badge counts',
        '@block/badge': { title: 'ok', color: 'success', variant: 'status' },
      },
    });
    expect(serializeSnapshot(snapshot.root!)).toMatchInlineSnapshot(`
      {
        "id": "$/0",
        "props": {
          "children": {
            "id": "$/0/0/0",
            "props": {
              "color": "success",
              "title": "ok",
              "variant": "status",
            },
            "type": "@element/badge",
          },
          "content": "What the badge counts",
          "size": "md",
        },
        "type": "@element/tooltip",
      }
    `);
    engine.dispose();
  });

  test('resolves an expression content with the child under `block`', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { count: { '@expr/state': 3 } },
        '@block/tooltip': {
          content: { '@expr/handlebars': '{{count}} rules' },
          block: { '@block/text': 'child' },
        },
      },
    });
    expect(serializeSnapshot(snapshot.root!)).toMatchInlineSnapshot(`
      {
        "id": "$/0/0",
        "props": {
          "children": {
            "id": "$/0/0/0/0",
            "props": {
              "color": "default",
              "size": "sm",
              "text": "child",
              "width": "auto",
            },
            "type": "@element/text",
          },
          "content": "3 rules",
          "size": "md",
        },
        "type": "@element/tooltip",
      }
    `);
    engine.dispose();
  });

  test('renders without a child, leaving the element to draw an info icon', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tooltip': { content: 'What this panel measures' },
    });
    expect(serializeSnapshot(snapshot.root!)).toMatchInlineSnapshot(`
      {
        "id": "$/0",
        "props": {
          "content": "What this panel measures",
          "size": "md",
        },
        "type": "@element/tooltip",
      }
    `);
    engine.dispose();
  });

  test('omits an empty content, so the element renders the child without a tooltip', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tooltip': { content: '', '@block/text': 'child' },
    });
    expect(snapshot.root!.props).not.toHaveProperty('content');
    engine.dispose();
  });
});
