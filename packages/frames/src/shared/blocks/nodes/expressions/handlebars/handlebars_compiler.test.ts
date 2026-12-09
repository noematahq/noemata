import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { Context } from '../../../runtime/context/context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { countedSource } from '../../testing/counted_source.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { extractKeysFromTemplate } from './handlebars_compiler.ts';

describe('@expr/handlebars', () => {
  test('renders a static template (string shorthand)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': 'Hello, world!' } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'Hello, world!' });
    engine.dispose();
  });

  test('renders with object form', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('name', new BehaviorSubject('Alice'));
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': { template: 'Hello, {{name}}!' } } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'Hello, Alice!' });
    engine.dispose();
  });

  test('renders with multiple context variables', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('method', new BehaviorSubject('GET'));
    engine.getRootContext().set('path', new BehaviorSubject('/api/users'));
    const snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': '{{method}} {{path}}' } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'GET /api/users' });
    engine.dispose();
  });

  test('re-renders when context value changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('name', new BehaviorSubject('Alice'));

    const snapshot1 = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': 'Hello, {{name}}!' } },
    });

    expect(snapshot1.root!.props).toMatchObject({ text: 'Hello, Alice!' });

    engine.getRootContext().setBindingValue('name', 'Bob');

    await engine.waitUntilSettled();
    const snapshot2 = engine.buildSnapshot();
    expect(snapshot2.root!.props).toMatchObject({ text: 'Hello, Bob!' });

    engine.dispose();
  });

  test('re-renders when template prop changes', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('name', new BehaviorSubject('Alice'));

    let snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': 'Hello, {{name}}!' } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'Hello, Alice!' });

    snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': 'Welcome, {{name}}!' } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'Welcome, Alice!' });

    engine.getRootContext().setBindingValue('name', 'Bob');
    snapshot = await renderAndSettle(engine, {
      '@block/text': { text: { '@expr/handlebars': 'Goodbye, {{name}}!' } },
    });
    expect(snapshot.root!.props).toMatchObject({ text: 'Goodbye, Bob!' });

    engine.dispose();
  });
});

describe('extractKeysFromTemplate', () => {
  test('plain references read their root; dotted roots and segment literals resolve', () => {
    expect(extractKeysFromTemplate('{{name}} {{user.email}} {{[alert.value]}}').sort()).toEqual([
      'alert.value',
      'name',
      'user',
    ]);
  });

  test('@root.name reads name', () => {
    expect(extractKeysFromTemplate('{{@root.Instance}} {{@index}}')).toEqual(['Instance']);
  });

  test('a call reads its arguments, never the helper name', () => {
    expect(
      extractKeysFromTemplate('{{#if flag}}{{upper name}}{{else}}{{fallback}}{{/if}}').sort(),
    ).toEqual(['fallback', 'flag', 'name']);
    expect(extractKeysFromTemplate('{{format value unit=unit_name}}').sort()).toEqual([
      'unit_name',
      'value',
    ]);
    expect(extractKeysFromTemplate('{{#if (gt value threshold)}}over{{/if}}').sort()).toEqual([
      'threshold',
      'value',
    ]);
  });

  test('this and @data references read no key', () => {
    expect(extractKeysFromTemplate('{{#each items}}{{this}} {{@index}}{{/each}}')).toEqual([
      'items',
    ]);
  });
});

describe('@expr/handlebars rows form', () => {
  const source = Table.fromDocuments([
    { Workflow: 'Server errors', Instance: 'main', Value: 0.07 },
    { Workflow: 'Slow workflows', Instance: 'api', Value: 31 },
  ]);

  async function render(expression: unknown, context: Record<string, unknown> = {}) {
    const { hooks } = await createCompilerEnv([
      '@expr/literal',
      '@expr/handlebars',
      '@expr/derive',
      '@expr/pipeline',
    ]);
    for (const [key, value] of Object.entries(context)) {
      (hooks.context as Context).set(key, new BehaviorSubject<unknown>(value));
    }
    let result$!: Observable<unknown>;
    hooks.cycle(() => {
      result$ = useCompiler()(expression as never, hooks.context);
    });
    return firstValueFrom(result$);
  }

  test('renders each row and reads no context', async () => {
    const column = await render(
      {
        '@expr/handlebars': [{ '@expr/literal': source }, '{{Workflow}} · {{Instance}} ({{unit}})'],
      },
      { unit: 'ratio', Instance: 'shadowed' },
    );
    expect(column).toBeInstanceOf(Column);
    expect([...(column as Column)]).toEqual(['Server errors · main ()', 'Slow workflows · api ()']);
  });

  test('renders as a pipeline step over the incoming table', async () => {
    const column = await render({
      '@expr/pipeline': [{ '@expr/literal': source }, { '@expr/handlebars': '{{Instance}}' }],
    });
    expect([...(column as Column)]).toEqual(['main', 'api']);
  });

  test('takes the object form with `from`', async () => {
    const column = await render({
      '@expr/handlebars': { from: { '@expr/literal': source }, template: '{{Instance}}' },
    });
    expect([...(column as Column)]).toEqual(['main', 'api']);
  });

  test('renders a @expr/derive entry over its input table', async () => {
    const table = await render({
      '@expr/derive': {
        from: { '@expr/literal': source },
        as: { Label: { '@expr/handlebars': '{{Workflow}} · {{Instance}}' } },
      },
    });
    expect((table as Table).toRecords().map((row) => row.Label)).toEqual([
      'Server errors · main',
      'Slow workflows · api',
    ]);
  });

  test('formats values with the format helper', async () => {
    const column = await render({
      '@expr/handlebars': [
        { '@expr/literal': source },
        '{{Instance}}: {{format Value "number" decimals=2}}',
      ],
    });
    expect([...(column as Column)]).toEqual(['main: 0.07', 'api: 31']);
  });

  test('decodes only the columns the template reads', async () => {
    const toRecords = vi.spyOn(Table.prototype, 'toRecords');
    const toArray = vi.spyOn(Column.prototype, 'toArray');
    try {
      const column = await render({
        '@expr/handlebars': [{ '@expr/literal': source }, '{{Instance}} ({{@root.Workflow}})'],
      });
      expect([...(column as Column)]).toEqual(['main (Server errors)', 'api (Slow workflows)']);
      expect(toRecords).not.toHaveBeenCalled();
      expect(toArray).toHaveBeenCalledTimes(2);
    } finally {
      toRecords.mockRestore();
      toArray.mockRestore();
    }
  });

  test('reads every column when the template reads the row as a whole', async () => {
    const column = await render({
      '@expr/handlebars': [{ '@expr/literal': source }, '{{lookup this "Instance"}}'],
    });
    expect([...(column as Column)]).toEqual(['main', 'api']);
  });

  test('inserts values without HTML escaping', async () => {
    const column = await render({
      '@expr/handlebars': [
        { '@expr/literal': Table.fromDocuments([{ Name: `it's a&b <c> "d" =e` }]) },
        '{{Name}}',
      ],
    });
    expect([...(column as Column)]).toEqual([`it's a&b <c> "d" =e`]);
  });
});

describe('HandlebarsExpression', () => {
  test('a changed template re-renders the rows without re-running from', async () => {
    const { env, context } = await createInstanceEnv(['@expr/get_context', '@expr/handlebars']);
    const rows = countedSource(Table.fromDocuments([{ Name: 'a' }, { Name: 'b' }]));
    context.set('rows', rows.source$);
    const from = { '@expr/get_context': 'rows' };
    const instance = env.create('@expr/handlebars');
    instance.next({ from, template: '{{Name}}' });
    const received: unknown[] = [];
    instance.output$.subscribe((column) => received.push([...(column as Column)]));
    instance.next({ from, template: '<{{Name}}>' });

    expect({ received, subscriptions: rows.subscriptions() }).toEqual({
      received: [
        ['a', 'b'],
        ['<a>', '<b>'],
      ],
      subscriptions: 1,
    });
    instance.dispose();
  });
});
