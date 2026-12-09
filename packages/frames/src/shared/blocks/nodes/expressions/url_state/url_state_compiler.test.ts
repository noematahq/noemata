// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

function setUrl(search: string): void {
  window.history.replaceState(null, '', search ? `/?${search}` : '/');
}

/** Simulate an external navigation (jsdom has no Navigation API → popstate). */
function navigate(search: string): void {
  setUrl(search);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function param(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name);
}

beforeEach(() => setUrl(''));
afterEach(() => setUrl(''));

describe('@expr/url_state', () => {
  test('seeds from the default when the param is absent, and leaves the URL clean', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'light' });
    expect(param('theme')).toBeNull();
    engine.dispose();
  });

  test('seeds from the URL when the param is present', async () => {
    setUrl('theme=dark');
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'dark' });
    engine.dispose();
  });

  test('writing the binding mirrors to the URL; resetting to default clears it', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });

    engine.getContextById('root').setBindingValue('theme', 'dark');
    await engine.waitUntilSettled();
    expect(param('theme')).toBe('dark');

    engine.getContextById('root').setBindingValue('theme', 'light');
    await engine.waitUntilSettled();
    expect(param('theme')).toBeNull();
    engine.dispose();
  });

  test('external URL changes flow back into the binding', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });

    navigate('theme=solarized');
    await engine.waitUntilSettled();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ text: 'solarized' });
    engine.dispose();
  });

  test('preserves the value type and rejects schema-invalid values', async () => {
    setUrl('count=5');
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          count: { '@expr/url_state': { key: 'count', schema: { type: 'number' }, defaults: 0 } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{count}}' } } },
      },
    });
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ text: '5' });

    // A value that fails the schema (wrong type) falls back to the default.
    navigate('count=%22nope%22');
    await engine.waitUntilSettled();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ text: '0' });
    engine.dispose();
  });

  test('timerange codec writes one history entry with bare, readable from / to', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          _timerange: {
            '@expr/url_state': {
              codec: 'timerange',
              defaults: { '@expr/timerange': { from: { value: -15, unit: 'minutes' } } },
            },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{_timerange.from.unit}}' } } },
      },
    });

    expect(param('from')).toBeNull();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ text: 'minutes' });

    const before = window.history.length;
    engine.getContextById('root').setBindingValue('_timerange', {
      start: 0,
      end: 0,
      from: { value: -1, unit: 'hours' },
      to: 'now',
    });
    await engine.waitUntilSettled();
    expect(param('from')).toBe('now-1h');
    expect(param('to')).toBe('now');
    // The two params were written in a single navigation.
    expect(window.history.length).toBe(before + 1);
    engine.dispose();
  });

  test('an external URL change to from / to shifts the timerange', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          tr: {
            '@expr/url_state': {
              codec: 'timerange',
              defaults: { '@expr/timerange': { from: { value: -15, unit: 'minutes' } } },
            },
          },
        },
        block: {
          '@block/text': { text: { '@expr/handlebars': '{{tr.from.value}} {{tr.from.unit}}' } },
        },
      },
    });
    // Seeds from the default range.
    expect(snapshot.root!.props).toMatchObject({ text: '-15 minutes' });

    // Back button / shared deep-link changes the range.
    navigate('from=now-1h&to=now');
    await engine.waitUntilSettled();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ text: '-1 hours' });
    engine.dispose();
  });

  test('timerange codec namespaces secondary ranges under the key', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          bg: {
            '@expr/url_state': {
              key: 'bg',
              codec: 'timerange',
              defaults: { '@expr/timerange': { from: { value: -1, unit: 'days' } } },
            },
          },
        },
        block: { '@block/text': { text: 'x' } },
      },
    });

    engine.getContextById('root').setBindingValue('bg', {
      start: 0,
      end: 0,
      from: { value: -7, unit: 'days' },
      to: 'now',
    });
    await engine.waitUntilSettled();
    expect(param('bg.from')).toBe('now-7d');
    expect(param('bg.to')).toBe('now');
    engine.dispose();
  });
  test('an unrelated URL change does not re-resolve (drift) the timerange', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
    // A non-default range, so the params persist in the URL.
    setUrl('from=now-1h&to=now');
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          tr: {
            '@expr/url_state': {
              codec: 'timerange',
              defaults: { '@expr/timerange': { from: { value: -15, unit: 'minutes' } } },
            },
          },
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{tr.start}}' } } },
      },
    });
    const start = () => (buildUnwrappedSnapshot(engine).root!.props as { text: unknown }).text;
    const initialStart = start();

    // Time advances, then an UNRELATED param (theme) changes.
    now.mockReturnValue(1_000_000_060_000); // +60s
    engine.getContextById('root').setBindingValue('theme', 'dark');
    await engine.waitUntilSettled();
    const afterStart = start();

    expect(afterStart).toBe(initialStart); // timerange should NOT have moved
    engine.dispose();
  });

  test('does not drift after writing its own range when a later nav fires', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          tr: {
            '@expr/url_state': {
              codec: 'timerange',
              defaults: { '@expr/timerange': { from: { value: -15, unit: 'minutes' } } },
            },
          },
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{tr.start}}' } } },
      },
    });
    const start = () => (buildUnwrappedSnapshot(engine).root!.props as { text: unknown }).text;

    // The user sets an explicit range (a write, not a seed-from-URL).
    engine.getContextById('root').setBindingValue('tr', {
      start: 111,
      end: 222,
      from: { value: -1, unit: 'hours' },
      to: 'now',
    });
    await engine.waitUntilSettled();
    expect(start()).toBe('111');

    // Time passes; a later, unrelated navigation fires.
    now.mockReturnValue(1_000_000_060_000);
    engine.getContextById('root').setBindingValue('theme', 'dark');
    await engine.waitUntilSettled();
    expect(start()).toBe('111'); // must NOT have re-resolved
    engine.dispose();
  });

  test('does not write the URL on load (read-only mount)', async () => {
    // A deep-link whose value equals the default: loading must not strip it
    // or push a history entry.
    setUrl('theme=light');
    const before = window.history.length;
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });
    expect(param('theme')).toBe('light'); // not cleared
    expect(window.history.length).toBe(before); // no entry pushed
    engine.dispose();
  });

  test('history: replace updates the URL without adding a history entry', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {
          theme: {
            '@expr/url_state': {
              key: 'theme',
              schema: { type: 'string' },
              defaults: 'light',
              history: 'replace',
            },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });

    const before = window.history.length;
    engine.getContextById('root').setBindingValue('theme', 'dark');
    await engine.waitUntilSettled();
    expect(param('theme')).toBe('dark');
    expect(window.history.length).toBe(before); // replaced, not pushed
    engine.dispose();
  });

  test('observes a programmatic history.pushState (no popstate)', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
        block: { '@block/text': { text: { '@expr/handlebars': '{{theme}}' } } },
      },
    });

    // Another part of the app navigates programmatically — no popstate fires,
    // but the patched history notifies.
    window.history.pushState(null, '', '/?theme=dark');
    await engine.waitUntilSettled();
    expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({ text: 'dark' });
    engine.dispose();
  });

  describe('an empty URL state default with a clearable option and case expression', () => {
    const filteredOption = {
      '@block/context': {
        extend: {
          endpoint: {
            '@expr/url_state': { key: 'endpoint', schema: { type: 'string' }, defaults: '' },
          },
        },
        block: {
          '@block/option': {
            single: {
              // The placeholder exposes which query branch the filter selects.
              placeholder: {
                '@expr/case': {
                  lookup: {
                    from: { '@expr/get': 'endpoint' },
                    cases: { '': 'all' },
                    default: 'one',
                  },
                },
              },
              clearable: { empty_label: 'All endpoints' },
              options: [{ value: '/a' }],
              selected: { '@expr/context_state': 'endpoint' },
            },
          },
        },
      },
    };

    test('writes a selection and removes the param when cleared', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, filteredOption);
      expect(snapshot.root!.props).toMatchObject({ selected: '', placeholder: 'all' });

      const setSelected = snapshot.root!.props!.setSelected as (next: string) => void;
      setSelected('/a');
      await engine.waitUntilSettled();
      expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({
        selected: '/a',
        placeholder: 'one',
      });
      expect(param('endpoint')).toBe('/a');

      setSelected('');
      await engine.waitUntilSettled();
      expect(buildUnwrappedSnapshot(engine).root!.props).toMatchObject({
        selected: '',
        placeholder: 'all',
      });
      expect(param('endpoint')).toBeNull();
      engine.dispose();
    });

    test.each([
      { search: 'endpoint=', name: 'empty' },
      { search: 'endpoint=null', name: 'null' },
    ])('uses the empty branch for an $name param', async ({ search }) => {
      setUrl(search);
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, filteredOption);
      expect(snapshot.root!.props).toMatchObject({ selected: '', placeholder: 'all' });
      engine.dispose();
    });
  });
});
