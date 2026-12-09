import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const DEFAULTS = { code: '', language: 'plaintext' };

describe('@block/code', () => {
  test('renders string shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/code': 'console.log(1)' });
    expect(snapshot.root!.type).toBe('@element/code');
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, code: 'console.log(1)' });
    engine.dispose();
  });

  test('renders object props with literal values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/code': { code: 'SELECT 1', language: 'sql' },
    });
    expect(snapshot.root!.props).toEqual({ code: 'SELECT 1', language: 'sql' });
    engine.dispose();
  });

  test('renders expression shorthand via @expr/literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/code': { '@expr/literal': 'print("hi")' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, code: 'print("hi")' });
    engine.dispose();
  });

  test('resolves language expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/code': {
        code: 'x = 1',
        language: { '@expr/literal': 'python' },
      },
    });
    expect(snapshot.root!.props).toEqual({ code: 'x = 1', language: 'python' });
    engine.dispose();
  });

  test('uses defaults for optional props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/code': { code: 'noop' },
    });
    expect(snapshot.root!.props).toEqual({ ...DEFAULTS, code: 'noop' });
    engine.dispose();
  });

  test('coerces non-string code values to strings', async () => {
    const cases = {
      object: { key: 'value' },
      array: ['a', 'b', 1],
      number: 42,
      null: null,
    };

    const rendered = Object.fromEntries(
      await Promise.all(
        Object.entries(cases).map(async ([name, value]) => {
          const engine = await createTestEngine();
          try {
            const snapshot = await renderAndSettle(engine, {
              '@block/code': { code: { '@expr/literal': value } },
            });
            return [name, snapshot.root!.props] as const;
          } finally {
            engine.dispose();
          }
        }),
      ),
    );

    expect(rendered).toEqual({
      object: { ...DEFAULTS, code: '{\n  "key": "value"\n}' },
      array: { ...DEFAULTS, code: '[\n  "a",\n  "b",\n  1\n]' },
      number: { ...DEFAULTS, code: '42' },
      null: DEFAULTS,
    });
  });

  test('passes display options to the element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/code': {
        code: 'SELECT 1',
        language: 'sql',
        wrap: true,
        line_numbers: true,
        max_lines: 12,
        copy: true,
      },
    });
    expect(snapshot.root!.props).toEqual({
      code: 'SELECT 1',
      language: 'sql',
      wrap: true,
      lineNumbers: true,
      maxLines: 12,
      copy: true,
    });
    engine.dispose();
  });
});
