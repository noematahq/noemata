import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import type { ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import { LazyTableSpecs } from './lazy_table_specs.ts';

describe('LazyTableSpecs', () => {
  it('builds a table once, when it is first read, and nothing for its other lookups', () => {
    const built: string[] = [];
    const tables = new LazyTableSpecs(
      new Map([
        ['spans', 'otel_traces'],
        ['logs', 'otel_logs'],
      ]),
      (alias, table): ViewTableSpec => {
        built.push(alias);
        return {
          ...tableIdentifiers(testInterning.cached, alias, table),
          table,
          scalars: new Map(),
          aggregates: new Map(),
        };
      },
      (name) => (name === 'Errors' ? ['logs'] : []),
    );
    const beforeGet = {
      size: tables.size,
      keys: [...tables.keys()],
      declaring: tables.declaring('Errors'),
      unknown: tables.get('metrics'),
      built: [...built],
    };
    const first = tables.get('logs');
    expect({ beforeGet, table: first?.table, same: tables.get('logs') === first, built }).toEqual({
      beforeGet: {
        size: 2,
        keys: ['spans', 'logs'],
        declaring: ['logs'],
        unknown: undefined,
        built: [],
      },
      table: 'otel_logs',
      same: true,
      built: ['logs'],
    });
  });
});
