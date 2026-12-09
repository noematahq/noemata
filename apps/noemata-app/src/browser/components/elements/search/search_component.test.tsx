// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

// The overlay layer treats a null tokenizer result as "no highlighting", so
// stubbing to `null` exercises the fallback path production takes when the
// tokenizer fails and keeps highlight markup out of these assertions. Hoisted
// by vi.mock above any non-type imports that pull this module transitively.
vi.mock('@noemata/clickhouse/shared/sql_completion/tokens.ts', () => ({
  tokenizeSQL: () => ({ tokens: [], error: undefined }),
}));

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type {
  SQLCompletionSuggestionRequest,
  SQLValidationResult,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import type { Filter } from '@noemata/frames/shared/blocks/runtime/filter_context.ts';
import { SearchComponent } from './search_component.tsx';
import type { Suggestion } from './search_types.ts';

afterEach(() => {
  cleanup();
});

function s(label: string, opts: Partial<Suggestion> = {}): Suggestion {
  return { label, insertText: label, kind: 'column', ...opts };
}

/** Convert (input, cursor) → request-shape and resolve sync. */
function makeGetSuggestions(
  fn: (input: string, cursor: number) => SuggestionResult,
): (
  request: SQLCompletionSuggestionRequest,
  options: { signal: AbortSignal },
) => Promise<SuggestionResult> {
  return ({ input, cursor }) => Promise.resolve(fn(input, cursor));
}

const noValidationErrors = (
  _input: string,
  _options: { signal: AbortSignal },
): Promise<SQLValidationResult> => Promise.resolve({ errors: [] });

interface HarnessProps {
  getSuggestions: (
    request: SQLCompletionSuggestionRequest,
    options: { signal: AbortSignal },
  ) => Promise<SuggestionResult>;
  validate?: (input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>;
  onFilterChange?: (next: Filter | undefined) => void;
}

function Harness({ getSuggestions, validate = noValidationErrors, onFilterChange }: HarnessProps) {
  return (
    <ChakraProvider value={defaultSystem}>
      <SearchComponent
        onFilterChange={onFilterChange ?? (() => {})}
        getSuggestions={getSuggestions}
        validate={validate}
      />
    </ChakraProvider>
  );
}

async function focusInput() {
  const input = screen.getByRole('combobox') as HTMLInputElement;
  await act(async () => {
    input.focus();
    fireEvent.focus(input);
    await Promise.resolve();
  });
  return input;
}

/**
 * Type `text` into the input and place the caret at `cursor` (default:
 * end of input). Uses `fireEvent.change` so React picks up the value
 * via its controlled-input pipeline.
 */
async function setInputTo(
  input: HTMLInputElement,
  text: string,
  cursor: number = text.length,
): Promise<void> {
  await act(async () => {
    fireEvent.change(input, { target: { value: text } });
    await Promise.resolve();
  });
  input.setSelectionRange(cursor, cursor);
  fireEvent.select(input);
  await act(async () => {
    await Promise.resolve();
  });
}

describe('SearchComponent', () => {
  describe('accept-suggestion correctness', () => {
    it("accepts 'IsError' when the cursor sits inside 'IsErr' without doubling characters", async () => {
      const getSuggestions = vi.fn(
        makeGetSuggestions(() => ({
          suggestions: [s('IsError')],
          range: { start: 0, end: 5 },
        })),
      );
      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await setInputTo(input, 'IsErr', 1);
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBeGreaterThan(0));

      await act(async () => {
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Tab' });
        await Promise.resolve();
      });

      expect(input.value).toBe('IsError');
    });

    it('accepts at end-of-prefix without touching characters after the range', async () => {
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [s('status_code')],
        range: { start: 0, end: 4 },
      }));
      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await setInputTo(input, 'stat = 200', 4);
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBeGreaterThan(0));

      await act(async () => {
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Tab' });
        await Promise.resolve();
      });
      await waitFor(() => expect(input.value).toBe('status_code = 200'));
    });
  });

  describe('no immediate re-suggest after accept', () => {
    it('keeps the popover dismissed after accept until the user types again', async () => {
      const getSuggestions = vi.fn(
        makeGetSuggestions((input, cursor) => {
          // Suggest 'status_code' for any prefix that ends in a partial word.
          let start = cursor;
          while (start > 0 && /\w/.test(input[start - 1] ?? '')) {
            start--;
          }
          const word = input.slice(start, cursor);
          if (word === 'sta') {
            return { suggestions: [s('status_code')], range: { start, end: cursor } };
          }
          // After accept the cursor sits past 'status_code'; without
          // suppression the bar would refetch and pop up a fresh list.
          return {
            suggestions: [s('something_else')],
            range: { start: cursor, end: cursor },
          };
        }),
      );

      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await setInputTo(input, 'sta');
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));

      await act(async () => {
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Tab' });
        await Promise.resolve();
      });
      await waitFor(() => expect(input.value).toBe('status_code'));

      // Give the suppression effect time to settle, then assert the
      // popover did NOT immediately re-open with the post-accept
      // suggestion list.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.queryAllByRole('option').length).toBe(0);

      // Now the user types — popover reopens with fresh suggestions.
      await setInputTo(input, 'status_codex');
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));
    });
  });

  describe('keyboard', () => {
    it("Enter on empty input commits undefined, clearing the bar's own filter", async () => {
      const onFilterChange = vi.fn<(next: Filter | undefined) => void>();
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [],
        range: { start: 0, end: 0 },
      }));

      render(<Harness onFilterChange={onFilterChange} getSuggestions={getSuggestions} />);
      const input = await focusInput();

      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onFilterChange.mock.calls).toEqual([[undefined]]);
      expect(input.value).toBe('');
    });

    it('Enter commits the current input as a single Filter and keeps the text visible', async () => {
      const onFilterChange = vi.fn<(next: Filter | undefined) => void>();
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [],
        range: { start: 0, end: 0 },
      }));
      const predicate = "status = 200 AND service = 'web'";

      render(<Harness onFilterChange={onFilterChange} getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await setInputTo(input, predicate);

      fireEvent.keyDown(input, { key: 'Enter' });

      // Single-conjunct commit — the whole input becomes one filter.
      await waitFor(() => {
        expect(onFilterChange.mock.calls).toEqual([
          [{ expression: { sql: predicate, parameters: {} }, label: predicate }],
        ]);
      });
      expect(input.value).toBe(predicate);
    });

    it('Escape dismisses the popover, next edit re-opens', async () => {
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [s('status')],
        range: { start: 0, end: 0 },
      }));

      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));

      fireEvent.keyDown(input, { key: 'Escape' });
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(0));

      await act(async () => {
        fireEvent.change(input, { target: { value: 's' } });
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));
    });

    it('ArrowDown/ArrowUp move the highlight via aria-activedescendant', async () => {
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [s('a'), s('b'), s('c')],
        range: { start: 0, end: 0 },
      }));

      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(3));

      expect(input.getAttribute('aria-activedescendant')).toBeNull();
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      await waitFor(() => expect(input.getAttribute('aria-activedescendant')).toMatch(/option-0$/));
      const first = input.getAttribute('aria-activedescendant');
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      await waitFor(() => expect(input.getAttribute('aria-activedescendant')).not.toBe(first));
      const second = input.getAttribute('aria-activedescendant');
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      await waitFor(() => expect(input.getAttribute('aria-activedescendant')).not.toBe(second));
    });

    it('Cmd/Ctrl+Space reopens a dismissed popover without typing', async () => {
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [s('status'), s('span_kind')],
        range: { start: 0, end: 0 },
      }));

      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(2));

      fireEvent.keyDown(input, { key: 'Escape' });
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(0));

      await act(async () => {
        fireEvent.keyDown(input, { key: ' ', metaKey: true });
        await Promise.resolve();
      });

      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(2));
    });
  });

  describe('back-to-back suggestion accepts', () => {
    it('accepts a second suggestion against the latest post-first-accept value', async () => {
      const getSuggestions = vi.fn(
        makeGetSuggestions((input, cursor) => {
          let start = cursor;
          while (start > 0 && /\w/.test(input[start - 1] ?? '')) {
            start--;
          }
          const word = input.slice(start, cursor);
          if (word === 'st') {
            return { suggestions: [s('status_code')], range: { start, end: cursor } };
          }
          if (word === 'status_code_e') {
            return { suggestions: [s('status_code_extra')], range: { start, end: cursor } };
          }
          return { suggestions: [], range: { start: cursor, end: cursor } };
        }),
      );

      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await setInputTo(input, 'st');
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));

      await act(async () => {
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Tab' });
        await Promise.resolve();
      });
      await waitFor(() => expect(input.value).toBe('status_code'));

      // Suppression keeps the popover closed after accept. Type a real
      // edit (matching the second suggestion's prefix) to re-open.
      await setInputTo(input, 'status_code_e');
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(1));

      await act(async () => {
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Tab' });
        await Promise.resolve();
      });
      await waitFor(() => expect(input.value).toBe('status_code_extra'));
    });
  });

  describe('loading + error preservation', () => {
    it('keeps the previous suggestion list visible while a new fetch is loading', async () => {
      let resolveSecond!: (r: SuggestionResult) => void;
      const getSuggestions = vi
        .fn<HarnessProps['getSuggestions']>()
        .mockImplementationOnce(async () => ({
          suggestions: [s('status'), s('span_kind')],
          range: { start: 0, end: 0 },
        }))
        .mockImplementationOnce(
          () =>
            new Promise<SuggestionResult>((res) => {
              resolveSecond = res;
            }),
        );

      render(<Harness getSuggestions={getSuggestions} />);
      const input = await focusInput();
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(2));

      await act(async () => {
        fireEvent.change(input, { target: { value: 's' } });
        await Promise.resolve();
      });

      expect(screen.queryAllByRole('option').length).toBe(2);
      expect(screen.getByText('status')).toBeTruthy();

      await act(async () => {
        resolveSecond({
          suggestions: [s('status'), s('span_kind'), s('service_name')],
          range: { start: 0, end: 1 },
        });
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.queryAllByRole('option').length).toBe(3));
    });
  });

  describe('validation', () => {
    it('blocks Enter-commit when the validation round-trip reports errors', async () => {
      const onFilterChange = vi.fn<(next: Filter | undefined) => void>();
      const getSuggestions = makeGetSuggestions(() => ({
        suggestions: [],
        range: { start: 0, end: 0 },
      }));
      const validate = (input: string): Promise<SQLValidationResult> =>
        Promise.resolve(
          input === ''
            ? { errors: [] }
            : { errors: [{ message: 'no', severity: 'error' as const }] },
        );
      render(
        <Harness
          getSuggestions={getSuggestions}
          validate={validate}
          onFilterChange={onFilterChange}
        />,
      );
      const input = await focusInput();
      await setInputTo(input, 'bogus');

      await act(async () => {
        fireEvent.keyDown(input, { key: 'Enter' });
        await Promise.resolve();
      });
      expect(onFilterChange).not.toHaveBeenCalled();
    });
  });
});
