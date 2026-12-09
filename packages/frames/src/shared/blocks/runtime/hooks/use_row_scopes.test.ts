import { expect, test } from 'vitest';
import type { Observable } from 'rxjs';
import { createCompilerEnv } from '../../nodes/testing/create_compiler_env.ts';
import { type RowValues, useRowScopes } from './use_row_scopes.ts';

async function createRowEnv() {
  const env = await createCompilerEnv(['@expr/get_context', '@expr/handlebars']);
  const cycle = (rows: readonly RowValues[], keys: readonly string[] | null = null) =>
    env.hooks.cycle(() => useRowScopes(rows, keys));
  return { ...env, cycle };
}

/** The values `output$` emits while `run` runs. */
function collect<T>(output$: Observable<T>, run: () => void): T[] {
  const values: T[] = [];
  const subscription = output$.subscribe((value) => values.push(value));
  try {
    run();
  } finally {
    subscription.unsubscribe();
  }
  return values;
}

test('a new value of a row reaches its compiled expression through the binding', async () => {
  const { hooks, context, cycle } = await createRowEnv();
  try {
    const first = cycle([{ name: 'a' }, { name: 'b' }]);
    const scopes = first.scopes;
    const output$ = scopes[0].compile('name', { '@expr/get_context': 'name' });

    const values = collect(output$, () => {
      const second = cycle([{ name: 'x' }, { name: 'b' }]);
      expect(second.scopes).toBe(scopes);
      expect(second.scopes[0].compile('name', { '@expr/get_context': 'name' })).toBe(output$);
    });
    expect(values).toEqual(['a', 'x']);
  } finally {
    hooks.dispose();
    context.dispose();
  }
});

test('a row whose field names change gets a new scope', async () => {
  const { hooks, context, cycle } = await createRowEnv();
  try {
    const before = cycle([{ name: 'a' }]).scopes;
    const after = cycle([{ label: 'a' }]).scopes;
    expect(after).not.toBe(before);
    expect(after[0].hasFields(['label'])).toBe(true);
    expect(after[0].field('name')).toBeUndefined();
  } finally {
    hooks.dispose();
    context.dispose();
  }
});

test('a keyed row keeps its scope when it moves to another index', async () => {
  const { hooks, context, cycle } = await createRowEnv();
  try {
    const [a, b] = cycle([{ name: 'a' }, { name: 'b' }], ['a', 'b']).scopes;
    const output$ = b.compile('name', { '@expr/get_context': 'name' });

    const values = collect(output$, () => {
      const moved = cycle([{ name: 'b2' }, { name: 'c' }], ['b', 'c']).scopes;
      expect(moved[0]).toBe(b);
      expect(moved[1]).not.toBe(a);
    });
    expect(values).toEqual(['b', 'b2']);
  } finally {
    hooks.dispose();
    context.dispose();
  }
});

test('a removed row disposes the instances compiled in its scope', async () => {
  const { hooks, context, cycle } = await createRowEnv();
  try {
    const removed = cycle([{ name: 'a' }, { name: 'b' }]).scopes[1];
    let completed = false;
    const subscription = removed
      .compile('name', { '@expr/get_context': 'name' })
      .subscribe({ complete: () => (completed = true) });
    cycle([{ name: 'a' }]);
    expect(completed).toBe(true);
    subscription.unsubscribe();
  } finally {
    hooks.dispose();
    context.dispose();
  }
});

test('combine emits once per update of every row', async () => {
  const { hooks, context, cycle } = await createRowEnv();
  try {
    const rowScopes = cycle([{ n: 1 }, { n: 2 }, { n: 3 }]);
    const combined$ = rowScopes.combine(
      rowScopes.scopes.map((row) => row.compile('n', { '@expr/handlebars': '{{n}}' })),
    );
    const values = collect(combined$, () => {
      cycle([{ n: 4 }, { n: 5 }, { n: 6 }]);
    });
    expect(values).toEqual([
      ['1', '2', '3'],
      ['4', '5', '6'],
    ]);
  } finally {
    hooks.dispose();
    context.dispose();
  }
});

test('an expression over two fields of a refreshed row reads only the new values', async () => {
  const env = await createCompilerEnv([
    '@expr/case',
    '@expr/get',
    '@expr/get_context',
    '@expr/json_parse',
  ]);
  const cycle = (rows: readonly RowValues[], keys: readonly string[] | null = null) =>
    env.hooks.cycle(() => useRowScopes(rows, keys));
  try {
    const row = cycle([{ payload: '42', kind: 'json' }]).scopes[0];
    const output$ = row.compile('payload', {
      '@expr/case': {
        lookup: {
          from: { '@expr/get': 'kind' },
          cases: { json: { '@expr/json_parse': { from: { '@expr/get_context': 'payload' } } } },
          default: { '@expr/get_context': 'payload' },
        },
      },
    });
    const outcomes: unknown[] = [];
    const subscription = output$.subscribe({
      next: (value) => outcomes.push(value),
      error: (error: unknown) => outcomes.push({ error: String(error) }),
    });

    cycle([{ payload: 'plain text', kind: 'text' }]);

    expect(outcomes).toEqual([42, 'plain text']);
    subscription.unsubscribe();
  } finally {
    env.hooks.dispose();
    env.context.dispose();
  }
});
