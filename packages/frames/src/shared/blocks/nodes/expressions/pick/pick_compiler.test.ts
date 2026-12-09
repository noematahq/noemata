import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

const VALUES = {
  path: '@frames/a.workflows.json',
  name: 'bursts',
  service: 'checkout',
  threshold: 2,
};

describe('@expr/pick and @expr/omit', () => {
  test('pick keeps the listed keys of a literal object, and omit drops them', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          picked: { '@expr/pick': { from: VALUES, keys: ['service', 'threshold', 'absent'] } },
          rest: { '@expr/omit': { from: VALUES, keys: ['service', 'threshold'] } },
        },
        block: {
          '@block/text': {
            text: {
              '@expr/handlebars':
                'picked: {{picked.service}}/{{picked.threshold}}/{{picked.path}}/{{picked.absent}} rest: {{rest.path}}/{{rest.name}}/{{rest.service}}',
            },
          },
        },
      },
    });
    expect(snapshot.root?.props).toMatchObject({
      text: 'picked: checkout/2// rest: @frames/a.workflows.json/bursts/',
    });
    engine.dispose();
  });

  test('follows an expression source and resolves a non-object to an empty object', async () => {
    const engine = await createTestEngine();
    const source$ = new BehaviorSubject<unknown>({ a: 1, b: 2 });
    engine.getRootContext().set('source', source$);
    const block = {
      '@block/context': {
        extend: {
          picked: { '@expr/pick': { from: { '@expr/get_context': 'source' }, keys: ['a'] } },
        },
        block: { '@block/text': { text: { '@expr/handlebars': 'a={{picked.a}} b={{picked.b}}' } } },
      },
    } as const;
    const first = await renderAndSettle(engine, block);
    source$.next('text');
    await engine.waitUntilSettled();
    const second = engine.buildSnapshot();
    expect([first.root?.props?.['text'], second.root?.props?.['text']]).toEqual([
      'a=1 b=',
      'a= b=',
    ]);
    engine.dispose();
  });
});
