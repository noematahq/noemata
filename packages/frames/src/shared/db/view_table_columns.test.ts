import { describe, expect, it } from 'vitest';
import { firstValueFrom } from 'rxjs';
import type { DBViewMetadata } from './db_view_metadata.ts';
import {
  createViewTableColumns$,
  tablesCarrying,
  type ViewTableColumns,
} from './view_table_columns.ts';

/**
 * An autocomplete whose `columnNames` records each call and resolves only when
 * the test says so, so a test can observe the fan-out and hold it in flight.
 */
function fakeAutocomplete(columns: Record<string, string[]>) {
  const calls: string[] = [];
  const signals: AbortSignal[] = [];
  const pending: Array<() => void> = [];
  const autocomplete = {
    columnNames: (table: string, options: { signal: AbortSignal }) => {
      calls.push(table);
      signals.push(options.signal);
      return new Promise<ReadonlySet<string>>((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), {
          once: true,
        });
        pending.push(() => resolve(new Set(columns[table] ?? [])));
      });
    },
  } as unknown as DBViewMetadata;
  return {
    autocomplete,
    calls,
    signals,
    /** Settle every lookup issued so far. */
    resolveAll() {
      for (const settle of pending.splice(0)) {
        settle();
      }
    },
  };
}

describe('createViewTableColumns$', () => {
  it('maps each alias to the names it resolves, dropping the unreadable ones', async () => {
    const fake = fakeAutocomplete({ logs: ['Body', 'ServiceName'], traces: ['SpanId'] });
    const columns$ = createViewTableColumns$(fake.autocomplete, ['logs', 'traces']);

    const settled = firstValueFrom(columns$);
    fake.resolveAll();
    const byTable = await settled;

    expect(Object.fromEntries([...byTable].map(([t, c]) => [t, [...c].sort()]))).toEqual({
      logs: ['Body', 'ServiceName'],
      traces: ['SpanId'],
    });
  });

  it('resolves once for every subscriber on the runtime, not once per block', async () => {
    const fake = fakeAutocomplete({ logs: ['Body'] });
    const columns$ = createViewTableColumns$(fake.autocomplete, ['logs']);

    const first = firstValueFrom(columns$);
    const second = firstValueFrom(columns$);
    fake.resolveAll();
    await Promise.all([first, second]);
    // A third subscriber after it latched replays rather than re-asking.
    await firstValueFrom(columns$);

    expect(fake.calls).toEqual(['logs']);
  });

  it('aborts the in-flight lookup when the last subscriber leaves', async () => {
    const fake = fakeAutocomplete({ logs: ['Body'] });
    const columns$ = createViewTableColumns$(fake.autocomplete, ['logs']);

    const a = columns$.subscribe();
    const b = columns$.subscribe();
    a.unsubscribe();
    expect(fake.signals[0]!.aborted).toBe(false);

    b.unsubscribe();
    expect(fake.signals[0]!.aborted).toBe(true);
  });

  it('re-runs for a subscriber that arrives after an abandoned run', async () => {
    // An abandoned run must not retain its incomplete column map.
    const fake = fakeAutocomplete({ logs: ['Body'] });
    const columns$ = createViewTableColumns$(fake.autocomplete, ['logs']);

    columns$.subscribe().unsubscribe();

    const settled = firstValueFrom(columns$);
    fake.resolveAll();
    expect([...(await settled).get('logs')!]).toEqual(['Body']);
    expect(fake.calls).toEqual(['logs', 'logs']);
  });

  it('never asks when the view has no tables', async () => {
    const fake = fakeAutocomplete({});
    await expect(firstValueFrom(createViewTableColumns$(fake.autocomplete, []))).resolves.toEqual(
      new Map(),
    );
    expect(fake.calls).toEqual([]);
  });
});

describe('tablesCarrying', () => {
  const byTable: ViewTableColumns = new Map([
    ['logs', new Set(['Body', 'ServiceName'])],
    ['traces', new Set(['SpanId', 'ServiceName'])],
  ]);

  it('names every table resolving all of the columns', () => {
    expect(tablesCarrying(byTable, ['ServiceName'])).toEqual(['logs', 'traces']);
    expect(tablesCarrying(byTable, ['Body'])).toEqual(['logs']);
    expect(tablesCarrying(byTable, ['Body', 'ServiceName'])).toEqual(['logs']);
  });

  it('is empty when no table resolves them all', () => {
    expect(tablesCarrying(byTable, ['Body', 'SpanId'])).toEqual([]);
    expect(tablesCarrying(byTable, ['Nope'])).toEqual([]);
  });
});
