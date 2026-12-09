import { useMemo } from 'react';
import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { abortError } from '@noemata/std/abort.ts';
import type {
  SQLCompletionSuggestionRequest,
  SQLValidationResult,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { QueryTextCompletionProvider } from '@noemata/frames/shared/db/query_text_completion.ts';
import { ElementStory } from '../testing/element_story.tsx';
import {
  createDummyAutocomplete,
  createDummyFrameRuntime,
  type DecorateComplete,
} from '../testing/dummy_frame_runtime.ts';
import { SearchComponent } from './search_component.tsx';

/**
 * Shared frame for every story — pins the bar to a reasonable width
 * so the popover has room to breathe and the layered overlay
 * alignment is visible without competing with the Storybook chrome.
 */
function BarFrame({ children }: { children: React.ReactNode }) {
  return (
    <Box width="720px" padding="lg">
      {children}
    </Box>
  );
}

/** Slow-down decorator: every fetch waits `ms` before resolving. */
function withDelay(ms: number) {
  return (base: QueryTextCompletionProvider['complete']): QueryTextCompletionProvider['complete'] =>
    async (context, opts) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        opts.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(abortError());
        });
      });
      return base(context, opts);
    };
}

/** Fail the first fetch, then resolve normally. */
function failOnce() {
  let failed = false;
  return (base: QueryTextCompletionProvider['complete']): QueryTextCompletionProvider['complete'] =>
    async (context, opts) => {
      if (!failed) {
        failed = true;
        throw new Error('Simulated backend failure');
      }
      return base(context, opts);
    };
}

/** Fail every fetch — exercises the persistent error state + banner. */
function alwaysFail() {
  return (): QueryTextCompletionProvider['complete'] => async () => {
    throw new Error('Suggestion backend unavailable');
  };
}

// ────────────────────────────────────────────────────────────────────
// Component-level harness — used for the stories that need to swap
// the validator (the block's deliberately-minimal API doesn't expose
// that knob).
// ────────────────────────────────────────────────────────────────────

type GetSuggestionsFn = (
  request: SQLCompletionSuggestionRequest,
  options: { signal: AbortSignal },
) => Promise<SuggestionResult>;

/** The `where` completion over the dummy's single `spans` table. */
function whereSuggestions(metadata: DBViewMetadata): GetSuggestionsFn {
  return ({ input, cursor }, { signal }) =>
    metadata.complete({ kind: 'where', input, cursor, tables: ['spans'], signal });
}

type ValidateFn = (input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>;

const noValidationErrors: ValidateFn = async () => ({ errors: [] });

function rangedErrorValidator(message: string, start: number, end: number): ValidateFn {
  return async (input) =>
    input
      ? {
          errors: [
            {
              message,
              range: { start: Math.min(start, input.length), end: Math.min(end, input.length) },
              severity: 'error' as const,
            },
          ],
        }
      : { errors: [] };
}

function rangelessErrorValidator(message: string): ValidateFn {
  return async (input) =>
    input ? { errors: [{ message, severity: 'error' as const }] } : { errors: [] };
}

interface ControlledArgs {
  validate?: ValidateFn;
  /** Optional decorator for the dummy `complete` callback. */
  decorateComplete?: DecorateComplete;
}

function ControlledSearchComponent({
  validate = noValidationErrors,
  decorateComplete,
}: ControlledArgs) {
  const getSuggestions = useMemo<GetSuggestionsFn>(() => {
    const ac = createDummyAutocomplete(decorateComplete);
    return whereSuggestions(ac);
  }, [decorateComplete]);

  // No-op commit: these stories demo the validator and the suggestion
  // popover, not the write-through — the block-level stories cover that
  // via a real `@block/filter_context`.
  return (
    <SearchComponent
      onFilterChange={() => {}}
      getSuggestions={getSuggestions}
      validate={validate}
    />
  );
}

const meta = preview.meta({
  title: '@block/search',
  parameters: { layout: 'centered' },
});

// ────────────────────────────────────────────────────────────────────
// Block-level stories drive `@block/search` via ElementStory. They
// wrap it in `@block/filter_context` because the bar writes through
// the surrounding context (no wrap → commits silently no-op).
// ────────────────────────────────────────────────────────────────────

export const Default = meta.story({
  name: 'Default (empty, @block/search)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime()}
        block={{ '@block/filter_context': { '@block/search': {} } }}
      />
    </BarFrame>
  ),
});

export const WithPlaceholder = meta.story({
  name: 'Custom placeholder (@block/search)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime()}
        block={{
          '@block/filter_context': {
            '@block/search': { placeholder: 'Find spans by service, status, …' },
          },
        }}
      />
    </BarFrame>
  ),
});

export const SlowSuggestions = meta.story({
  name: 'Slow suggestions (@block/search; preserves stale list while loading)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime(withDelay(1500))}
        block={{ '@block/filter_context': { '@block/search': {} } }}
      />
    </BarFrame>
  ),
});

export const FailingFetchOnce = meta.story({
  name: 'Failing fetch (@block/search; error state, previous list preserved)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime(failOnce())}
        block={{ '@block/filter_context': { '@block/search': {} } }}
      />
    </BarFrame>
  ),
});

export const FailingFetch = meta.story({
  name: 'Failing fetch (@block/search; persistent error banner, no stale list)',
  render: () => (
    <BarFrame>
      <ElementStory
        frameRuntime={createDummyFrameRuntime(alwaysFail())}
        block={{ '@block/filter_context': { '@block/search': {} } }}
      />
    </BarFrame>
  ),
});

// ────────────────────────────────────────────────────────────────────
// Component-level stories mount SearchComponent directly so the demo
// can swap the validator (a knob the block API doesn't expose).
// ────────────────────────────────────────────────────────────────────

export const WithColumnSuggestions = meta.story({
  name: 'Component: column suggestions (cursor at end of typed prefix)',
  render: () => (
    <BarFrame>
      <ControlledSearchComponent />
    </BarFrame>
  ),
});

export const ValidationErrors = meta.story({
  name: 'Component: ranged validation error (squiggle after Enter)',
  render: () => (
    <BarFrame>
      <ControlledSearchComponent
        validate={rangedErrorValidator('Unknown column "unknown_col"', 0, 11)}
      />
    </BarFrame>
  ),
});

export const RangelessError = meta.story({
  name: 'Component: rangeless validation error (footer message after Enter)',
  render: () => (
    <BarFrame>
      <ControlledSearchComponent
        validate={rangelessErrorValidator('Query exceeds maximum length')}
      />
    </BarFrame>
  ),
});

export const BlockingError = meta.story({
  name: 'Component: failed validation blocks the commit',
  render: () => (
    <BarFrame>
      <ControlledSearchComponent
        validate={rangelessErrorValidator('Incomplete expression — finish the right-hand side')}
      />
    </BarFrame>
  ),
});
