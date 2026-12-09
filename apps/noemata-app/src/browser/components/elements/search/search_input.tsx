import { Box, Icon, Portal } from '@chakra-ui/react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { LuSearch } from 'react-icons/lu';
import type { KeyboardEvent, ReactNode } from 'react';
import { ensureError } from '@noemata/std/error.ts';
import type {
  SQLCompletionSuggestionRequest,
  SQLValidationError,
  SQLValidationResult,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import { ATTACHED_CONTROLS_CSS } from '../../../ui/attached_controls_css.ts';
import { TypeaheadInput } from '../../typeahead/typeahead_input.tsx';
import { TypeaheadSurface } from '../../typeahead/typeahead_surface.tsx';
import { TypeaheadLoadingIndicator } from '../../typeahead/typeahead_loading_indicator.tsx';
import { HighlightedInput } from './search_highlighted_input.tsx';
import { SuggestionPopover } from './search_suggestion_popover.tsx';
import type { Suggestion } from './search_types.ts';
import { useSuggestionState, visibleSuggestions } from './search_suggestion_state.ts';

export interface SearchInputProps {
  /**
   * Called when a commit (Enter or a trailing Done) passes validation —
   * receives the trimmed text (`''` for an empty commit, which skips
   * validation). What a commit *means* is the caller's contract: the
   * search bar replaces the surrounding context's filter list, the
   * filter bar appends or replaces a pill and closes.
   */
  onCommit: (text: string) => void;
  /**
   * Escape pressed while the suggestion popover is NOT open (a first
   * Escape dismisses an open popover; only the follow-up reaches this).
   * The filter bar closes its expanded overlay on it.
   */
  onEscape?: () => void;
  /** Focus the input on mount — for inputs revealed by a click. */
  autoFocus?: boolean;
  /**
   * Seed text, cursor at its end — for editing an existing predicate.
   * Read once on mount; remount (via `key`) to reseed.
   */
  initialValue?: string;
  getSuggestions: (
    request: SQLCompletionSuggestionRequest,
    options: { signal: AbortSignal },
  ) => Promise<SuggestionResult>;
  /**
   * Commit-time validation — typically a cheap database round-trip
   * (see `useSearchSuggestions`). Called with the current text when the
   * reader confirms; a non-empty `errors` result blocks the commit and
   * renders inline. Aborted when the text changes mid-flight.
   */
  validate: (input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>;
  placeholder?: string;
  /**
   * Size token, aligned with Chakra's button sizes (`xs` = 32px,
   * `sm` = 36px) — attached trailing buttons take the same value.
   */
  size?: 'xs' | 'sm';
  /**
   * Attached trailing controls (the filter bar's Done + close buttons),
   * rendered as siblings of the input with collapsed border seams.
   * `commit` runs the same validated path as Enter; `hasErrors` /
   * `validating` mirror the commit state (e.g. to disable a commit
   * button). The suggestion popover anchors under the full row,
   * trailing included.
   */
  trailing?: (controls: {
    commit: () => void;
    hasErrors: boolean;
    validating: boolean;
  }) => ReactNode;
}

/**
 * The commit lifecycle: `idle` until a commit attempt, `validating`
 * while the round-trip is in flight (`raw` is the input text at the
 * attempt, `text` its trimmed form handed to `onCommit`), `invalid`
 * after a failed attempt (cleared by the next edit).
 */
type CommitState =
  | { status: 'idle' }
  | { status: 'validating'; raw: string; text: string }
  | { status: 'invalid'; errors: ReadonlyArray<SQLValidationError> };

/**
 * Single-input SQL WHERE-clause search input with autocomplete,
 * syntax highlighting, and validation. The shared machinery behind
 * `@element/search` and the filter bar's expanded add-filter input.
 *
 * Composition:
 *
 *  ┌───────────────────────────────────────────────────────────────┐
 *  │ [input with syntax highlighting]                        [⌛]  │
 *  │  └─popover ▼ (loading | rows | errors)                        │
 *  └───────────────────────────────────────────────────────────────┘
 *
 * The input holds the current predicate as plain text; Enter passes it
 * to `onCommit` and leaves the input as-is (a caller that wants a
 * cleared input unmounts this component on commit).
 *
 * Popover visibility is gated on focus and on the suggestion state:
 * `idle` and `dismissed` hide it, `ready`/`loading`/`error` show it
 * (loading and error preserve the previous row list for stability).
 *
 * Accept semantics: a suggestion replaces the entire prefix span
 * (`range`) returned by `getSuggestions`. After accept, the popover
 * stays dismissed until the user types again — `suppressUntilNextEdit`
 * latches the post-accept (value, cursor) so the auto-insert doesn't
 * itself re-open the popover with a fresh suggestion list.
 *
 * Commit flow: Enter (and a `trailing` Done button — same path) first
 * runs the async `validate` round-trip on the current text; only a
 * clean result reaches `onCommit`. A failed attempt renders its errors
 * inline (error border, squiggles for ranged errors, popover footer for
 * rangeless ones) and re-focuses the input; the next edit clears them
 * and aborts any in-flight validation. An empty commit (`''`) skips
 * validation — it means "close without change" to every caller.
 *
 * Keyboard map:
 * - ArrowDown/ArrowUp: move highlight (no wrap).
 * - Tab: accept highlighted suggestion (falls back to first row).
 * - Enter: commit the input (see above; `''` for an empty input).
 * - Escape: dismiss the popover (next edit re-opens); with the popover
 *   already closed, fire `onEscape`.
 * - Cmd/Ctrl+Space: explicitly reopen a dismissed popover.
 */
export function SearchInput({
  onCommit,
  onEscape,
  autoFocus = false,
  initialValue = '',
  getSuggestions,
  validate,
  placeholder = 'Filter…',
  size = 'sm',
  trailing,
}: SearchInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const [value, setValue] = useState(initialValue);
  const [cursor, setCursor] = useState(initialValue.length);

  // Tracks the most recently-known value. Cursor-only emissions
  // (`onSelect`/`onKeyUp`) need to attach the latest value so a
  // programmatic value update inside Tab-accept doesn't get clobbered
  // by a follow-on selectionchange event whose closure still holds the
  // pre-accept value.
  const lastValueRef = useRef(value);
  useEffect(() => {
    lastValueRef.current = value;
  }, [value]);

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus();
    }
  }, [autoFocus]);

  const [commitState, setCommitState] = useState<CommitState>({ status: 'idle' });

  const emitChange = useCallback((next: { value: string; cursor: number }) => {
    // A text edit invalidates the previous commit attempt: back to
    // `idle` clears a failure and unmounts an in-flight validation's
    // effect (whose cleanup aborts the round-trip). Cursor-only
    // emissions (arrow keys, clicks) leave the commit state alone.
    if (next.value !== lastValueRef.current) {
      setCommitState((prev) => (prev.status === 'idle' ? prev : { status: 'idle' }));
    }
    lastValueRef.current = next.value;
    setValue(next.value);
    setCursor(next.cursor);
  }, []);

  const inputErrors: ReadonlyArray<SQLValidationError> =
    commitState.status === 'invalid' ? commitState.errors : [];
  const validating = commitState.status === 'validating';

  const [focused, setFocused] = useState(false);

  // The shared `useSuggestionState` hook predates the request-shape
  // `getSuggestions` (it takes positional args). Adapt at the bar
  // boundary so the hook stays untouched.
  const adaptedGetSuggestions = useCallback(
    (input: string, c: number, signal: AbortSignal) =>
      getSuggestions({ input, cursor: c }, { signal }),
    [getSuggestions],
  );

  const { state, moveHighlight, dismiss, reopen, suppressUntilNextEdit } = useSuggestionState({
    value,
    cursor,
    enabled: focused,
    getSuggestions: adaptedGetSuggestions,
  });

  const visible = visibleSuggestions(state);
  // Aligned with the command palette and option dropdown: while focused, the
  // popover is always present and shows the current state — loading, results,
  // "No results", or an error banner. It hides only when dismissed (Esc,
  // outside click, or post-accept suppression).
  const popoverOpen = focused && state.status !== 'dismissed';

  // Outside-click dismiss. "Outside" means outside BOTH the bar
  // container AND the portal-mounted popover content. The popover
  // lives in a portal so it isn't inside `containerRef`; without the
  // explicit `popoverRef` check, clicking a suggestion row would fire
  // `dismiss()` here on mousedown, flip state away from `'ready'`, and
  // the row's onClick would no-op against the dismissed state.
  useEffect(() => {
    if (!popoverOpen) {
      return;
    }
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (containerRef.current?.contains(target)) {
        return;
      }
      if (popoverRef.current?.contains(target)) {
        return;
      }
      dismiss();
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [popoverOpen, dismiss]);

  const acceptSuggestion = useCallback(
    (suggestion: Suggestion, range: { start: number; end: number }) => {
      // Read from `lastValueRef` rather than the closure's `value` so a
      // second accept fired before commit sees the post-first-accept
      // text and computes off that.
      const current = lastValueRef.current;
      const nextValue =
        current.slice(0, range.start) + suggestion.insertText + current.slice(range.end);
      const offset =
        suggestion.cursorOffset !== undefined
          ? Math.max(0, Math.min(suggestion.insertText.length, suggestion.cursorOffset))
          : suggestion.insertText.length;
      const nextCursor = range.start + offset;
      emitChange({ value: nextValue, cursor: nextCursor });
      // Suppress the fetch effect's run triggered by this very setState
      // — the user just picked a suggestion and shouldn't be shown a
      // new popover at the inserted text's tail until they actively
      // edit again.
      suppressUntilNextEdit(nextValue, nextCursor);
      inputRef.current?.focus();
    },
    [emitChange, suppressUntilNextEdit],
  );

  // The single commit path — Enter and a trailing Done button both land
  // here. A pure state transition (the validation effect below does the
  // work): `trailing(...)` is called during render, so `commit` must
  // not touch refs. Reads `value` state (not `lastValueRef`) — commits
  // fire as discrete events, after any accept's update has flushed.
  const commit = useCallback(() => {
    if (commitState.status === 'validating') {
      return;
    }
    const text = value.trim();
    if (text === '') {
      onCommit('');
      return;
    }
    setCommitState({ status: 'validating', raw: value, text });
  }, [commitState.status, value, onCommit]);

  // Latest-callback refs (synced before the validation effect below
  // runs), so a mid-flight identity change of `validate`/`onCommit`
  // (e.g. the filter bar's commit callback re-memoizing on a context
  // filters change) doesn't tear down and re-issue the DB round-trip.
  const validateRef = useRef(validate);
  const onCommitRef = useRef(onCommit);
  useEffect(() => {
    validateRef.current = validate;
    onCommitRef.current = onCommit;
  });

  // Runs the attempt captured by `commit` — exactly one round-trip per
  // attempt. An edit or unmount tears the effect down mid-flight and
  // the cleanup aborts it, so a stale result can never commit.
  useEffect(() => {
    if (commitState.status !== 'validating') {
      return;
    }
    const { raw, text } = commitState;
    const controller = new AbortController();
    validateRef.current(raw, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) {
          return;
        }
        // Only `error`-severity issues block; warnings are advisory.
        if (!result.errors.some((e) => e.severity === 'error')) {
          setCommitState({ status: 'idle' });
          onCommitRef.current(text);
          return;
        }
        setCommitState({ status: 'invalid', errors: result.errors });
        // A failed attempt returns the reader to the text (a Done click
        // moved focus to the button) — and the refocus reopens the
        // popover, whose footer carries the rangeless error messages.
        inputRef.current?.focus();
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setCommitState({
          status: 'invalid',
          errors: [{ message: ensureError(error).message, severity: 'error' }],
        });
        inputRef.current?.focus();
      },
    );
    return () => controller.abort();
  }, [commitState]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === ' ' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        reopen();
        return;
      }
      switch (event.key) {
        case 'ArrowDown': {
          event.preventDefault();
          moveHighlight(1);
          return;
        }
        case 'ArrowUp': {
          event.preventDefault();
          moveHighlight(-1);
          return;
        }
        case 'Tab': {
          // Tab always accepts when the popover is open and the list is
          // ready — falling back to the first row if the user hasn't
          // moved highlight off `-1`. Without this fallback Tab bubbles
          // to the browser and moves focus out of the input.
          if (popoverOpen && state.status === 'ready' && state.suggestions.length > 0) {
            event.preventDefault();
            const index = state.highlighted >= 0 ? state.highlighted : 0;
            acceptSuggestion(state.suggestions[index], state.range);
          }
          return;
        }
        case 'Enter': {
          // Popover open AND the user has actively highlighted a row →
          // Enter accepts (same as Tab without the first-row fallback).
          // Otherwise Enter commits the input.
          if (
            popoverOpen &&
            state.status === 'ready' &&
            state.highlighted >= 0 &&
            state.suggestions[state.highlighted]
          ) {
            event.preventDefault();
            acceptSuggestion(state.suggestions[state.highlighted], state.range);
            return;
          }
          event.preventDefault();
          commit();
          return;
        }
        case 'Escape': {
          if (popoverOpen) {
            event.preventDefault();
            dismiss();
            return;
          }
          if (onEscape) {
            event.preventDefault();
            onEscape();
          }
          return;
        }
      }
    },
    [popoverOpen, state, acceptSuggestion, moveHighlight, dismiss, reopen, commit, onEscape],
  );

  const activeDescendantId =
    popoverOpen && visible && visible.highlighted >= 0
      ? `${listboxId}-option-${visible.highlighted}`
      : undefined;

  const rangelessErrors = inputErrors.filter((e) => !e.range);
  const fetchErrorMessage = state.status === 'error' ? state.message : undefined;

  return (
    <Box
      ref={containerRef}
      position="relative"
      width="100%"
      display="flex"
      alignItems="center"
      css={trailing ? ATTACHED_CONTROLS_CSS : undefined}
    >
      <Box flex="1" minWidth="0">
        <TypeaheadInput
          size={size}
          invalid={inputErrors.length > 0}
          startElement={
            <Icon size="sm" color="fg.muted">
              <LuSearch />
            </Icon>
          }
          endElement={
            <TypeaheadLoadingIndicator visible={state.status === 'loading' || validating} />
          }
        >
          <HighlightedInput
            value={value}
            cursor={cursor}
            placeholder={placeholder}
            errors={inputErrors}
            ariaActiveDescendant={activeDescendantId}
            ariaControls={listboxId}
            ariaExpanded={popoverOpen}
            inputRef={inputRef}
            onChange={emitChange}
            onCursorChange={(c) => emitChange({ value: lastValueRef.current, cursor: c })}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleKeyDown}
          />
        </TypeaheadInput>
      </Box>
      {trailing?.({ commit, hasErrors: inputErrors.length > 0, validating })}

      {popoverOpen && (
        <AnchoredPopover anchorRef={containerRef} popoverRef={popoverRef}>
          <SuggestionPopover
            listboxId={listboxId}
            suggestions={visible?.suggestions ?? []}
            prefix={visible ? value.slice(visible.range.start, visible.range.end) : ''}
            highlighted={visible?.highlighted ?? -1}
            isLoading={state.status === 'loading'}
            errorMessage={fetchErrorMessage}
            rangelessErrors={rangelessErrors}
            onSelect={(i) => {
              // Same guard as Tab-accept: only act on a fresh ready
              // list. Click on a carried-forward `previous*` row is a
              // no-op so we don't slice with a stale range.
              if (state.status === 'ready') {
                acceptSuggestion(state.suggestions[i], state.range);
              }
            }}
          />
        </AnchoredPopover>
      )}
    </Box>
  );
}

/**
 * Renders `children` into a portal, positioned just below `anchorRef`'s
 * bounding rect and pinned to its width. Re-measures on scroll / resize
 * so the popover stays glued to the input through layout changes; uses
 * `position: fixed` so we don't have to walk offset parents.
 *
 * Deliberately minimal — no auto-flip, no collision avoidance. The
 * search bar lives at the top of most pages, so anchoring below is
 * the right default; we'll graduate to floating-ui if real placements
 * become necessary.
 */
function AnchoredPopover({
  anchorRef,
  popoverRef,
  children,
}: {
  anchorRef: React.RefObject<HTMLElement | null>;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}) {
  const [rect, setRect] = useState<{ top: number; left: number; width: number } | null>(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) {
      return;
    }
    const measure = () => {
      const r = anchor.getBoundingClientRect();
      // Flush under the input (no gap): the surface's top edge is the input's
      // own bottom border, so the two read as one bordered container.
      setRect({ top: r.bottom, left: r.left, width: r.width });
    };
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [anchorRef]);

  if (!rect) {
    return null;
  }

  return (
    <Portal>
      <TypeaheadSurface
        ref={popoverRef}
        position="fixed"
        top={`${rect.top}px`}
        left={`${rect.left}px`}
        width={`${rect.width}px`}
        zIndex="popover"
      >
        {children}
      </TypeaheadSurface>
    </Portal>
  );
}
