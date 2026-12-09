import { Box, chakra } from '@chakra-ui/react';
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { tokenizeSQL } from '@noemata/clickhouse/shared/sql_completion/tokens.ts';
import { TOKEN_BOLD, TOKEN_COLOR, tokenCategory } from './search_token_style.ts';
import type { Range, SQLValidationError } from './search_types.ts';

interface HighlightedInputProps {
  value: string;
  cursor: number;
  placeholder?: string;
  errors?: ReadonlyArray<SQLValidationError>;
  ariaActiveDescendant?: string;
  ariaControls?: string;
  ariaExpanded: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onChange: (next: { value: string; cursor: number }) => void;
  onCursorChange: (cursor: number) => void;
  onFocus: () => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * Single-line SQL input with a syntax-highlighted overlay layer and an
 * inline squiggle layer for validation errors.
 *
 * The overlay technique:
 *
 * 1. The real `<input>` carries text, caret, and selection. Its text
 *    color is transparent (the caret stays visible via `caret-color`).
 * 2. A `<div>` underneath holds the same characters as tokenized spans
 *    with category-driven colors.
 * 3. Both layers share font, line-height, padding, and letter-spacing
 *    so columns line up character-for-character.
 * 4. When the input scrolls horizontally, the overlay's `scrollLeft`
 *    is mirrored to keep them aligned.
 *
 * Validation underlines render in the same overlay row, positioned by
 * slicing the source string to the error's start offset (for x-offset)
 * and length (for width) — the slice is rendered into an invisible
 * measuring span so it inherits the same font metrics, no manual
 * character-width math required.
 */
export function HighlightedInput({
  value,
  cursor,
  placeholder,
  errors,
  ariaActiveDescendant,
  ariaControls,
  ariaExpanded,
  inputRef,
  onChange,
  onCursorChange,
  onFocus,
  onBlur,
  onKeyDown,
}: HighlightedInputProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  // Set on focus; the next cursor-only event is treated as part of
  // the focus cycle and skipped. On click-focus the browser fires
  // `focus` followed by a `selectionchange` for the click position;
  // letting both flow through would fetch suggestions twice — once
  // for the stale caret, once for the new — and briefly flash the
  // wrong list. We send a single combined update from `onFocus`
  // instead.
  const justFocusedRef = useRef(false);

  // The tokens before a lexer error still highlight; the rest is plain text.
  const tokens = useMemo(() => tokenizeSQL(value).tokens, [value]);

  // Keep caret position controlled. Browsers reset selection on
  // value change; if the caller's `cursor` diverges from the DOM
  // caret, re-apply it.
  //
  // A non-collapsed DOM selection (e.g. double-click to select a word,
  // shift-click to extend) is user-driven — collapsing it to a caret
  // here would steal the selection mid-gesture. Only re-apply the
  // caret when the DOM selection is already collapsed.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    if (document.activeElement !== input) {
      return;
    }
    if (input.selectionStart !== input.selectionEnd) {
      return;
    }
    if (input.selectionStart !== cursor) {
      input.setSelectionRange(cursor, cursor);
    }
  }, [cursor, value, inputRef]);

  const syncScroll = () => {
    const input = inputRef.current;
    const overlay = overlayRef.current;
    if (!input || !overlay) {
      return;
    }
    overlay.scrollLeft = input.scrollLeft;
  };

  // The overlay must mirror the input's font-metrics exactly. We pin
  // both layers to a fixed font here rather than inheriting, so a
  // surrounding font change can't desync column widths.
  const sharedFont: CSSProperties = {
    fontFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: '12px',
    lineHeight: '20px',
    letterSpacing: 0,
  };

  return (
    <Box position="relative" flex="1" minW={0} height="20px">
      {/* Highlight overlay. Behind the input; aria-hidden so it does
        not duplicate the input's accessible name. */}
      <Box
        ref={overlayRef}
        aria-hidden
        position="absolute"
        inset={0}
        overflow="hidden"
        whiteSpace="pre"
        pointerEvents="none"
        css={{ ...sharedFont }}
      >
        {tokens.length === 0 ? (
          <chakra.span color="fg" css={{ ...sharedFont }}>
            {value}
          </chakra.span>
        ) : (
          renderTokens(value, tokens)
        )}
        {errors?.map((error, i) =>
          error.range ? (
            <ErrorSquiggle
              key={`${error.message}-${i}`}
              value={value}
              range={error.range}
              severity={error.severity}
              font={sharedFont}
            />
          ) : null,
        )}
      </Box>

      <chakra.input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        aria-activedescendant={ariaActiveDescendant}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        onChange={(e) =>
          onChange({
            value: e.target.value,
            cursor: e.target.selectionStart ?? e.target.value.length,
          })
        }
        onScroll={syncScroll}
        onSelect={(e) => {
          const target = e.currentTarget;
          // Skip emission while a range is selected — the user is
          // mid-selection and a popover anchored to a caret position
          // would be misleading. The caret-tracking effect also
          // avoids collapsing range selections, so combined the two
          // leave double-click word-select alone.
          if (target.selectionStart !== target.selectionEnd) {
            return;
          }
          if (justFocusedRef.current) {
            // First selectionchange after focus — let `onFocus` own the
            // cursor sync (it reads the DOM caret on the next frame).
            // Suppressing here avoids a stale-cursor fetch followed by
            // a correct-cursor refetch and the brief flash that causes.
            justFocusedRef.current = false;
            return;
          }
          const next = target.selectionStart ?? 0;
          if (next !== cursor) {
            onCursorChange(next);
          }
        }}
        onKeyUp={(e) => {
          // Arrow keys don't fire `change`; emit cursor moves from
          // here so suggestions re-fetch after `Home`/`End`/arrows.
          const target = e.currentTarget;
          if (target.selectionStart !== target.selectionEnd) {
            return;
          }
          const next = target.selectionStart ?? 0;
          if (next !== cursor) {
            onCursorChange(next);
          }
        }}
        onFocus={() => {
          justFocusedRef.current = true;
          onFocus();
          // The browser may not have placed the caret at the click
          // position yet (focus fires before selectionchange). Defer
          // one frame, then sync the cursor from the DOM in a single
          // combined update so the popover never opens for the stale
          // caret position.
          requestAnimationFrame(() => {
            const input = inputRef.current;
            if (!input || document.activeElement !== input) {
              return;
            }
            const next = input.selectionStart ?? 0;
            if (next !== cursor) {
              onCursorChange(next);
            }
            justFocusedRef.current = false;
          });
        }}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        css={{
          ...sharedFont,
          width: '100%',
          height: '100%',
          padding: 0,
          margin: 0,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: 'transparent',
          caretColor: 'var(--chakra-colors-fg)',
          // Keep selection visible behind the transparent text.
          '&::selection': { background: 'var(--chakra-colors-bg-emphasized)' },
          // The input text is transparent so the overlay is visible —
          // restore the placeholder's color explicitly.
          '&::placeholder': { color: 'var(--chakra-colors-fg-muted)' },
        }}
      />
    </Box>
  );
}

interface CompletionTokenLite {
  type: string;
  start: number;
  end: number;
}

function renderTokens(value: string, tokens: ReadonlyArray<CompletionTokenLite>) {
  // Walk tokens in order, emitting gap text (whitespace) between them
  // verbatim. This keeps the overlay's character positions identical
  // to the input's, which is what makes the layered alignment work.
  const parts: React.ReactNode[] = [];
  let position = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.start > position) {
      parts.push(
        <span key={`gap-${i}`} style={{ whiteSpace: 'pre' }}>
          {value.slice(position, t.start)}
        </span>,
      );
    }
    const category = tokenCategory(t.type);
    parts.push(
      <chakra.span
        key={`tok-${i}`}
        color={TOKEN_COLOR[category]}
        fontWeight={TOKEN_BOLD.has(category) ? 'semibold' : 'normal'}
      >
        {value.slice(t.start, t.end)}
      </chakra.span>,
    );
    position = t.end;
  }
  if (position < value.length) {
    parts.push(
      <span key="tail" style={{ whiteSpace: 'pre' }}>
        {value.slice(position)}
      </span>,
    );
  }
  return parts;
}

interface ErrorSquiggleProps {
  value: string;
  range: Range;
  severity: 'error' | 'warning';
  font: CSSProperties;
}

/**
 * Wavy underline for one validation error.
 *
 * Renders as a positioned overlay that uses a hidden measurement span
 * (`value.slice(0, range.start)`) to absorb the same character-width
 * spacing as the input. This trick avoids any manual width math while
 * staying pixel-perfect across font fallback.
 */
function ErrorSquiggle({ value, range, severity, font }: ErrorSquiggleProps) {
  const before = value.slice(0, range.start);
  const text = value.slice(range.start, range.end);
  const color =
    severity === 'error' ? 'var(--chakra-colors-red-500)' : 'var(--chakra-colors-yellow-500)';
  return (
    <Box
      position="absolute"
      top={0}
      left={0}
      whiteSpace="pre"
      pointerEvents="none"
      css={{ ...font }}
    >
      <span style={{ visibility: 'hidden' }}>{before}</span>
      <span
        style={{
          textDecoration: 'underline wavy',
          textDecorationColor: color,
          textUnderlineOffset: '3px',
          // When the range is empty (zero-width error), draw at least
          // one character of squiggle so it's discoverable.
          minWidth: text.length === 0 ? '0.5em' : undefined,
          display: text.length === 0 ? 'inline-block' : undefined,
        }}
      >
        {text || ' '}
      </span>
    </Box>
  );
}
