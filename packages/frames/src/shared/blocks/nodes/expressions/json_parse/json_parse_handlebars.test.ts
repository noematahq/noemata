import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

/**
 * Frame-level integration of the `utf8 string → @expr/json_parse →
 * @expr/handlebars` chain: a JSON string is parsed into a plain object,
 * bound into a child context via `@block/context`, then its fields are
 * interpolated by `@expr/handlebars` (which reads from context). This
 * exercises the raw-string parse path returning an unwrapped value —
 * a `Scalar` envelope here would not expose `{{user.field}}`.
 */
describe('@expr/json_parse → @expr/handlebars (integration)', () => {
  test('parses a JSON string in context and templates its fields', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          user: {
            '@expr/json_parse': { from: { '@expr/state': '{"name":"Ada","role":"admin"}' } },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{user.name}} ({{user.role}})' } },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'Ada (admin)' });
    engine.dispose();
  });

  test('templates a nested field from the parsed object', async () => {
    const engine = await createTestEngine();
    const json = '{"name":"Grace","address":{"city":"NYC"}}';

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          user: { '@expr/json_parse': { from: { '@expr/state': json } } },
        },
        block: {
          '@block/text': {
            text: { '@expr/handlebars': '{{user.name}} lives in {{user.address.city}}' },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'Grace lives in NYC' });
    engine.dispose();
  });
});
