import { firstValueFrom } from 'rxjs';
import { describe, expect, test } from 'vitest';
import {
  createFilterAPI,
  currentOwnEntries,
  type Filter,
  type FilterAPI,
} from './filter_context.ts';

function f(label: string): Filter {
  return { expression: { sql: `${label} = 1`, parameters: {} }, label };
}

/** Own entries as `label` (+ `!` when disabled), in list order. */
function serializeOwn(api: FilterAPI): string[] {
  return currentOwnEntries(api).map(
    ({ filter }) => `${filter.label}${filter.disabled === true ? '!' : ''}`,
  );
}

/** Every in-scope filter as `label` → its scope tables, in list order. */
async function serializeAllScopes(api: FilterAPI): Promise<Array<[string, string[]]>> {
  const all = await firstValueFrom(api.allFilters$);
  return all.map((filter) => [filter.label ?? '', filter.tables ?? []]);
}

describe('createFilterAPI', () => {
  test('registers filters in order and reports them as own entries', () => {
    const api = createFilterAPI({});
    api.add(f('a'));
    api.add(f('b'));

    expect(serializeOwn(api)).toEqual(['a', 'b']);
  });

  test('a handle removes only its own entry', () => {
    const api = createFilterAPI({});
    const a = api.add(f('a'));
    api.add(f('b'));

    api.remove(a);

    expect(serializeOwn(api)).toEqual(['b']);
  });

  test('remove is idempotent', () => {
    const api = createFilterAPI({});
    const a = api.add(f('a'));

    api.remove(a);
    api.remove(a);

    expect(serializeOwn(api)).toEqual([]);
  });

  test('update replaces content in place, keeping position', () => {
    const api = createFilterAPI({});
    api.add(f('a'));
    const b = api.add(f('b'));
    api.add(f('c'));

    api.update(b, { ...f('b'), disabled: true });

    expect(serializeOwn(api)).toEqual(['a', 'b!', 'c']);
  });

  test('update never resurrects a removed entry', () => {
    const api = createFilterAPI({});
    const a = api.add(f('a'));
    api.remove(a);

    api.update(a, f('a'));

    expect(serializeOwn(api)).toEqual([]);
  });

  /**
   * Regression: a write-only contributor (`@block/search`) used to own a
   * `set()` that replaced the API's entire list, so committing a search
   * silently deleted a `@block/field_filter` selection registered next to
   * it. Every write now names one entry, so this is unconstructible.
   */
  test('one contributor cannot wipe another contributor', () => {
    const api = createFilterAPI({});
    api.add(f('fromFieldFilter'));

    // What `@block/search` does on commit: retire its own entry (it has
    // none yet), register the typed predicate.
    const fromSearch = api.add(f('fromSearch'));

    expect(serializeOwn(api)).toEqual(['fromFieldFilter', 'fromSearch']);

    // ...and on an empty-Enter clear, it retires only what it registered.
    api.remove(fromSearch);

    expect(serializeOwn(api)).toEqual(['fromFieldFilter']);
  });

  /**
   * Regression: a read-modify-write round-trip through the filter bar used to
   * mint a new content object, stranding the registering block's handle (which
   * removed by object reference) — its teardown silently no-opped and its next
   * registration accumulated a duplicate. Identity is not the content object,
   * so it cannot happen.
   */
  test('a handle still removes its entry after the bar edits that entry', () => {
    const api = createFilterAPI({});
    const handle = api.add(f('fromFieldFilter'));

    // The bar disables the pill — an edit to content the field filter owns.
    api.update(handle, { ...f('fromFieldFilter'), disabled: true });
    expect(serializeOwn(api)).toEqual(['fromFieldFilter!']);

    // The field filter's own teardown must still find it.
    api.remove(handle);

    expect(serializeOwn(api)).toEqual([]);
  });

  // A scope is a boundary, never a rewriter: `tables` reaches a filter only from
  // whoever built it, so nesting cannot widen or retag anyone's reach.
  test('passes each filter through untouched, whatever the nesting', async () => {
    const parent = createFilterAPI({});
    const child = createFilterAPI({ parent });

    parent.add({ ...f('fromParent'), tables: ['parent_table'] });
    child.add({ ...f('fromChild'), tables: ['child_table'] });
    child.add(f('unscoped'));

    expect(await serializeAllScopes(child)).toEqual([
      ['fromParent', ['parent_table']],
      ['fromChild', ['child_table']],
      ['unscoped', []],
    ]);
  });

  describe('allFilters$', () => {
    test('appends own filters to the parent chain', async () => {
      const parent = createFilterAPI({});
      const child = createFilterAPI({ parent });

      parent.add(f('fromParent'));
      child.add(f('fromChild'));

      expect(await serializeAllScopes(child)).toEqual([
        ['fromParent', []],
        ['fromChild', []],
      ]);
    });

    test('a child’s filters do not leak into the parent', async () => {
      const parent = createFilterAPI({});
      const child = createFilterAPI({ parent });

      child.add(f('fromChild'));

      expect(await serializeAllScopes(parent)).toEqual([]);
    });
  });
});
