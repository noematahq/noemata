import { describe, expect, it } from 'vitest';
import { createFilterAPI, currentOwnEntries } from './filter_context.ts';
import { buildFieldFilter, fieldFilterLabel, toggleFieldFilter } from './use_field_filter.ts';

describe('buildFieldFilter', () => {
  // The parameter is named after its column verbatim — the renderer makes the
  // name placeholder-safe, so this stays a readable hint.
  it('builds an equality predicate with a typed, column-derived parameter', () => {
    expect(buildFieldFilter({ column: 'service.name', value: 'auth', operator: 'eq' })).toEqual({
      expression: {
        kind: 'binary',
        body: {
          left: { kind: 'identifier', body: 'service.name' },
          operator: { equal: {} },
          right: { kind: 'param', body: { name: 'service.name', value: 'auth', type: 'string' } },
        },
      },
      label: 'service.name = auth',
    });
  });

  it('builds an inequality predicate for exclude', () => {
    const filter = buildFieldFilter({ column: 'level', value: 'error', operator: 'neq' });
    expect(filter.expression).toEqual({
      kind: 'binary',
      body: {
        left: { kind: 'identifier', body: 'level' },
        operator: { not_equal: {} },
        right: { kind: 'param', body: { name: 'level', value: 'error', type: 'string' } },
      },
    });
    expect(filter.label).toBe('level ≠ error');
  });

  it('binds the value with the requested logical type and preserves it', () => {
    const filter = buildFieldFilter({
      column: 'status_code',
      value: 503,
      operator: 'eq',
      type: 'uint32',
    });
    expect(filter.expression).toEqual({
      kind: 'binary',
      body: {
        left: { kind: 'identifier', body: 'status_code' },
        operator: { equal: {} },
        right: { kind: 'param', body: { name: 'status_code', value: 503, type: 'uint32' } },
      },
    });
    expect(filter.label).toBe('status_code = 503');
  });

  it('scopes the predicate to specific tables when given', () => {
    expect(
      buildFieldFilter({ column: 'host', value: 'a', operator: 'eq', tables: ['metrics'] }),
    ).toEqual({
      expression: {
        kind: 'binary',
        body: {
          left: { kind: 'identifier', body: 'host' },
          operator: { equal: {} },
          right: { kind: 'param', body: { name: 'host', value: 'a', type: 'string' } },
        },
      },
      label: 'host = a',
      tables: ['metrics'],
    });
  });

  it('labels a null value readably', () => {
    expect(fieldFilterLabel('col', 'eq', null)).toBe('col = null');
    expect(fieldFilterLabel('col', 'neq', undefined)).toBe('col ≠ null');
  });
});

describe('toggleFieldFilter', () => {
  const request = { column: 'service.name', value: 'auth', operator: 'eq' } as const;
  const labels = (api: ReturnType<typeof createFilterAPI>) =>
    currentOwnEntries(api).map((entry) => entry.filter.label);

  it('adds the predicate, and the same toggle takes it back off', () => {
    const api = createFilterAPI({});
    toggleFieldFilter(api, request);
    expect(labels(api)).toEqual(['service.name = auth']);
    toggleFieldFilter(api, request);
    expect(labels(api)).toEqual([]);
  });

  it('toggles by label, so filter and exclude coexist independently', () => {
    const api = createFilterAPI({});
    toggleFieldFilter(api, request);
    toggleFieldFilter(api, { ...request, operator: 'neq' });
    expect(labels(api)).toEqual(['service.name = auth', 'service.name ≠ auth']);
    toggleFieldFilter(api, request);
    expect(labels(api)).toEqual(['service.name ≠ auth']);
  });

  it('treats a disabled pill as inactive: toggling adds a fresh enabled filter', () => {
    const api = createFilterAPI({});
    toggleFieldFilter(api, request);
    const [entry] = currentOwnEntries(api);
    api.update(entry.handle, { ...entry.filter, disabled: true });
    toggleFieldFilter(api, request);
    expect(currentOwnEntries(api).map((e) => e.filter.disabled ?? false)).toEqual([true, false]);
  });

  it('removes by handle, so a bar edit does not strand the toggle', () => {
    const api = createFilterAPI({});
    toggleFieldFilter(api, request);
    const [entry] = currentOwnEntries(api);
    // The bar rewrites the entry's content in place (same label, new node).
    api.update(entry.handle, { ...entry.filter });
    toggleFieldFilter(api, request);
    expect(labels(api)).toEqual([]);
  });
});
