// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

// The overlay layer treats a null tokenizer result as "no highlighting", so
// stubbing to `null` exercises the fallback path production takes when the
// tokenizer fails and keeps highlight markup out of these assertions. Hoisted
// by vi.mock above any non-type imports that pull this module transitively.
vi.mock('@noemata/clickhouse/shared/sql_completion/tokens.ts', () => ({
  tokenizeSQL: () => ({ tokens: [], error: undefined }),
}));

import { useMemo } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type {
  SQLCompletionSuggestionRequest,
  SQLValidationResult,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import { q } from '@noemata/sql/query_node.ts';
import {
  createFilterAPI,
  currentOwnEntries,
  type Filter,
} from '@noemata/frames/shared/blocks/runtime/filter_context.ts';
import { FilterBarComponent } from './filter_bar_component.tsx';

afterEach(() => {
  cleanup();
});

const emptySuggestions = (
  _request: SQLCompletionSuggestionRequest,
  _options: { signal: AbortSignal },
): Promise<SuggestionResult> => Promise.resolve({ suggestions: [], range: { start: 0, end: 0 } });

const oneSuggestion = (
  _request: SQLCompletionSuggestionRequest,
  _options: { signal: AbortSignal },
): Promise<SuggestionResult> =>
  Promise.resolve({
    suggestions: [{ label: 'status_code', insertText: 'status_code', kind: 'column' as const }],
    range: { start: 0, end: 0 },
  });

const noValidationErrors = (
  _input: string,
  _options: { signal: AbortSignal },
): Promise<SQLValidationResult> => Promise.resolve({ errors: [] });

const everythingInvalid = (
  _input: string,
  _options: { signal: AbortSignal },
): Promise<SQLValidationResult> =>
  Promise.resolve({ errors: [{ message: 'broken predicate', severity: 'error' as const }] });

function sqlFilter(sql: string, extra: Partial<Filter> = {}): Filter {
  return { expression: { sql, parameters: {} }, label: sql, ...extra };
}

/**
 * One edit the bar emitted. Each callback names a single row by its opaque
 * `FilterHandle`; since a handle can't be asserted on, the recorder resolves
 * it back to the filter it named at record time (`target`). Recording all
 * three variants into one ordered list keeps an assertion to a single
 * `toEqual`: it pins which callback fired, in what order, with what — and, by
 * omission, that the other two didn't fire at all.
 */
type FilterEdit =
  | { add: Filter }
  | { update: { target: Filter | undefined; filter: Filter } }
  | { remove: { target: Filter | undefined } };

interface HarnessProps {
  filters?: ReadonlyArray<Filter>;
  /** Collects the bar's emitted edits, in call order. */
  edits?: FilterEdit[];
  getSuggestions?: typeof emptySuggestions;
  validate?: typeof noValidationErrors;
}

function Harness({
  filters = [],
  edits = [],
  getSuggestions = emptySuggestions,
  validate = noValidationErrors,
}: HarnessProps) {
  // Turn the ergonomic `filters` prop into the handle-addressed `entries` the
  // component now consumes. Built once per `filters` identity so the handles
  // stay stable while a test drives the bar (edits record to `edits`, never
  // back into `api`, so `entries` is static within a render); a rerender with
  // a different `filters` array rebuilds it, which is how the pill-keying test
  // drops a row.
  const api = useMemo(() => {
    const created = createFilterAPI({});
    filters.forEach((filter) => created.add(filter));
    return created;
  }, [filters]);
  const entries = currentOwnEntries(api);
  // Resolve an opaque handle back to the filter it named, so assertions can
  // pin the row an edit targeted without touching the handle itself.
  const byHandle = new Map(entries.map((entry) => [entry.handle, entry.filter] as const));
  return (
    <ChakraProvider value={defaultSystem}>
      <FilterBarComponent
        entries={entries}
        onFilterAdd={(filter) => {
          edits.push({ add: filter });
        }}
        onFilterUpdate={(handle, filter) => {
          edits.push({ update: { target: byHandle.get(handle), filter } });
        }}
        onFilterRemove={(handle) => {
          edits.push({ remove: { target: byHandle.get(handle) } });
        }}
        getSuggestions={getSuggestions}
        validate={validate}
      />
    </ChakraProvider>
  );
}

async function openBar() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }));
    await Promise.resolve();
  });
  return screen.getByRole('combobox') as HTMLInputElement;
}

async function typeInto(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: text } });
    await Promise.resolve();
  });
}

describe('FilterBarComponent', () => {
  it('renders only the plus button when empty', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('renders a pill per filter with toggle and remove buttons', () => {
    render(<Harness filters={[sqlFilter('status = 200'), sqlFilter('kind = 2')]} />);
    expect(screen.getByText('status = 200')).toBeTruthy();
    expect(screen.getByText('kind = 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disable filter: status = 200' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove filter: kind = 2' })).toBeTruthy();
  });

  it('plus opens the input and swaps to a close button in the same spot', async () => {
    render(<Harness />);
    const input = await openBar();
    expect(input).toBeTruthy();
    expect(document.activeElement).toBe(input);

    const closeButton = screen.getByRole('button', { name: 'Close filter input' });
    await act(async () => {
      fireEvent.click(closeButton);
      await Promise.resolve();
    });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add filter' }));
  });

  it('Enter adds the typed predicate as a new filter and closes the input', async () => {
    const edits: FilterEdit[] = [];
    render(<Harness filters={[sqlFilter('existing = 1')]} edits={edits} />);
    const input = await openBar();
    await typeInto(input, 'status = 500');

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await Promise.resolve();
    });

    // An add names only the new filter — the existing one is untouched.
    expect(edits).toEqual([{ add: sqlFilter('status = 500') }]);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('empty Enter closes the input without touching the filter list', async () => {
    const edits: FilterEdit[] = [];
    render(<Harness filters={[sqlFilter('kept = 1')]} edits={edits} />);
    const input = await openBar();

    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.keyDown(input, { key: 'Enter' });
      await Promise.resolve();
    });

    expect(edits).toEqual([]);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('Escape closes the input when no popover is open (blurred input)', async () => {
    render(<Harness />);
    const input = await openBar();

    // While focused the popover surface is always up (loading / results /
    // "No results"), so blur first — Escape must reach the bar directly
    // when there is genuinely no popover.
    await act(async () => {
      fireEvent.blur(input);
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
      await Promise.resolve();
    });
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('Escape dismisses an open popover first; a second Escape closes the input', async () => {
    render(<Harness getSuggestions={oneSuggestion} />);
    const input = await openBar();
    await typeInto(input, 's');
    await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
      await Promise.resolve();
    });
    expect(screen.queryAllByRole('option').length).toBe(0);
    expect(screen.getByRole('combobox')).toBeTruthy();

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
      await Promise.resolve();
    });
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('toggling a pill flips its disabled flag through onFilterUpdate', async () => {
    const edits: FilterEdit[] = [];
    render(
      <Harness
        filters={[sqlFilter('a = 1'), sqlFilter('b = 2', { disabled: true })]}
        edits={edits}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Disable filter: a = 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enable filter: b = 2' }));

    // Each toggle addresses exactly its own row by handle, so the other
    // pill's flag is untouched by construction rather than by round-tripping
    // the list.
    expect(edits).toEqual([
      { update: { target: sqlFilter('a = 1'), filter: sqlFilter('a = 1', { disabled: true }) } },
      {
        update: {
          target: sqlFilter('b = 2', { disabled: true }),
          filter: sqlFilter('b = 2', { disabled: false }),
        },
      },
    ]);
  });

  it('removing a pill removes exactly that row', () => {
    const edits: FilterEdit[] = [];
    render(<Harness filters={[sqlFilter('a = 1'), sqlFilter('b = 2')]} edits={edits} />);

    fireEvent.click(screen.getByRole('button', { name: 'Remove filter: a = 1' }));
    expect(edits).toEqual([{ remove: { target: sqlFilter('a = 1') } }]);
  });

  it('removing a pill keeps the surviving pills mounted on their DOM nodes', () => {
    // Pills are keyed by filter identity, not index: removal must unmount
    // exactly the removed pill. Index keys would shift each survivor's
    // content into its left neighbor's node, replaying transitions (a pill
    // visibly "animates in" on every removal).
    const filters = [
      sqlFilter('a = 1'),
      sqlFilter('b = 2'),
      sqlFilter('c = 3', { disabled: true }),
    ];
    const { rerender } = render(<Harness filters={filters} />);
    const survivor = screen.getByRole('button', { name: 'Remove filter: c = 3' });

    rerender(<Harness filters={[filters[0], filters[2]]} />);
    expect(screen.queryByRole('button', { name: 'Remove filter: b = 2' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove filter: c = 3' })).toBe(survivor);
  });

  it('renders duplicate predicates as distinct pills, each removing its own row', () => {
    const edits: FilterEdit[] = [];
    render(<Harness filters={[sqlFilter('dup = 1'), sqlFilter('dup = 1')]} edits={edits} />);

    const removeButtons = screen.getAllByRole('button', { name: 'Remove filter: dup = 1' });
    expect(removeButtons).toHaveLength(2);

    fireEvent.click(removeButtons[0]);
    fireEvent.click(removeButtons[1]);
    // Identical predicates, but each pill carries a distinct handle, so both
    // removals fire — each naming its own entry (resolved back to the same
    // structural filter).
    expect(edits).toEqual([
      { remove: { target: sqlFilter('dup = 1') } },
      { remove: { target: sqlFilter('dup = 1') } },
    ]);
  });

  it('clicking a pill label opens the editor seeded with the SQL, cursor at end', async () => {
    render(<Harness filters={[sqlFilter('a = 1', { label: 'my label' })]} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit filter: my label' }));
      await Promise.resolve();
    });

    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('a = 1');
    expect(input.selectionStart).toBe('a = 1'.length);
  });

  // A node-built predicate (`@block/field_filter`'s IN list, a plot brush) has
  // no flat SQL form: opening the editor on it would show an empty input and
  // hide the pill — and its remove button — behind the overlay. It stays a
  // label, so pausing and removing keep working.
  it('renders a filter with no SQL text as a read-only label, still removable', async () => {
    const edits: FilterEdit[] = [];
    const nodeFilter: Filter = {
      expression: q.uncached.in(q.uncached.ident('Env'), {
        values: { expressions: [q.uncached.param('e0', 'dev', 'string')] },
      }),
      label: 'Env: dev',
    };
    render(<Harness filters={[nodeFilter]} edits={edits} />);

    expect(screen.queryByRole('button', { name: 'Edit filter: Env: dev' })).toBeNull();
    expect(screen.getByText('Env: dev')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove filter: Env: dev' }));
      await Promise.resolve();
    });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(edits).toEqual([{ remove: { target: nodeFilter } }]);
  });

  it('committing an edit replaces the filter in place, keeping position and disabled', async () => {
    const edits: FilterEdit[] = [];
    render(
      <Harness
        filters={[sqlFilter('a = 1'), sqlFilter('b = 2', { disabled: true })]}
        edits={edits}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit filter: b = 2' }));
      await Promise.resolve();
    });
    const input = screen.getByRole('combobox') as HTMLInputElement;
    await typeInto(input, 'c = 3');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await Promise.resolve();
    });

    // The edit addresses the entry captured at open by its handle; `disabled`
    // survives because the emitted filter merges over that captured filter
    // (the `target`) rather than replacing it.
    expect(edits).toEqual([
      {
        update: {
          target: sqlFilter('b = 2', { disabled: true }),
          filter: sqlFilter('c = 3', { disabled: true }),
        },
      },
    ]);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('the Done button commits the typed predicate and closes the input', async () => {
    const edits: FilterEdit[] = [];
    render(<Harness edits={edits} />);
    const input = await openBar();
    await typeInto(input, 'status = 500');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      await Promise.resolve();
    });

    expect(edits).toEqual([{ add: sqlFilter('status = 500') }]);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('a failed validation round-trip blocks the commit and disables Done', async () => {
    const edits: FilterEdit[] = [];
    render(<Harness edits={edits} validate={everythingInvalid} />);
    const input = await openBar();
    await typeInto(input, 'status >');

    const done = screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement;
    expect(done.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(done);
      await Promise.resolve();
    });

    expect(edits).toEqual([]);
    expect(screen.getByRole('combobox')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true);

    // Enter on the still-invalid attempt doesn't commit either.
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await Promise.resolve();
    });
    expect(edits).toEqual([]);
  });

  it('editing after a failed attempt clears the error and re-enables Done', async () => {
    const validate = vi
      .fn<(input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>>()
      .mockResolvedValueOnce({
        errors: [{ message: 'broken predicate', severity: 'error' }],
      })
      .mockResolvedValue({ errors: [] });
    const edits: FilterEdit[] = [];
    render(<Harness edits={edits} validate={validate} />);
    const input = await openBar();
    await typeInto(input, 'status >');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      await Promise.resolve();
    });
    expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true);

    await typeInto(input, 'status > 500');
    expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(
      false,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      await Promise.resolve();
    });
    expect(edits).toEqual([{ add: sqlFilter('status > 500') }]);
  });

  it('clearing the input and pressing Enter cancels an edit without changes', async () => {
    const edits: FilterEdit[] = [];
    render(<Harness filters={[sqlFilter('a = 1')]} edits={edits} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit filter: a = 1' }));
      await Promise.resolve();
    });
    const input = screen.getByRole('combobox') as HTMLInputElement;
    await typeInto(input, '');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await Promise.resolve();
    });

    expect(edits).toEqual([]);
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
