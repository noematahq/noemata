import { Box, Icon, Spinner, Text, type BoxProps } from '@chakra-ui/react';
import { LuSearchX } from 'react-icons/lu';
import type { ReactNode } from 'react';
import { edgeRule } from '../../ui/rule.ts';
import {
  TYPEAHEAD_ROW_HEIGHT,
  TYPEAHEAD_ROW_LINE_HEIGHT,
  type TypeaheadDensity,
} from './typeahead_row_metrics.ts';
import { TypeaheadRowContent } from './typeahead_row_content.tsx';

interface TypeaheadEmptyStateProps {
  /** Show the loading affordance instead of the empty label. */
  isLoading: boolean;
  /** Message shown when not loading and there are no rows. */
  emptyLabel: string;
  /**
   * Match the host list's row density so the placeholder is the same height and
   * inline padding as a result row. `compact` (search, option) is the default;
   * the command palette passes `comfortable`.
   */
  density?: TypeaheadDensity;
}

/**
 * The body placeholder a typeahead list shows when it has no rows: a spinner +
 * "Loading…" while results are in flight (and nothing stale to keep), otherwise
 * an icon + muted empty message. Built on the shared {@link TypeaheadRowContent}
 * inside a row-height box so the loader/icon and text line up with a result
 * row's icon and label at the same density. Errors are NOT shown here — they
 * render as a {@link TypeaheadStatusBanner} pinned to the bottom of the list so
 * any results stay visible. Shared by the search popover, command palette, and
 * option dropdown.
 */
export function TypeaheadEmptyState({
  isLoading,
  emptyLabel,
  density = 'compact',
}: TypeaheadEmptyStateProps) {
  return (
    <Box
      display="flex"
      alignItems="center"
      paddingX="sm"
      color="fg.muted"
      lineHeight={TYPEAHEAD_ROW_LINE_HEIGHT}
      css={{ height: TYPEAHEAD_ROW_HEIGHT[density] }}
    >
      <TypeaheadRowContent
        compact={density === 'compact'}
        icon={
          isLoading ? (
            <Spinner size="xs" />
          ) : (
            <Icon size="xs">
              <LuSearchX />
            </Icon>
          )
        }
        label={isLoading ? 'Loading…' : emptyLabel}
      />
    </Box>
  );
}

interface TypeaheadStatusBannerProps extends BoxProps {
  children: ReactNode;
}

/**
 * A footer banner pinned to the bottom of a typeahead list, separated from the
 * rows by a hairline border. The shared chrome for surfacing an error (or a
 * rangeless validation warning) without hiding the results above it — keep the
 * list, append the message. Callers fill it with `Text` lines coloured by
 * severity (`fg.error` / `fg.warning`).
 */
export function TypeaheadStatusBanner({ children, ...rest }: TypeaheadStatusBannerProps) {
  return (
    <Box
      role="alert"
      {...edgeRule('top', 'border')}
      paddingX="md"
      paddingY="sm"
      bg="bg.subtle"
      {...rest}
    >
      {children}
    </Box>
  );
}

interface TypeaheadErrorBannerProps {
  error: Error;
}

/**
 * Convenience over {@link TypeaheadStatusBanner} for the common single-error
 * case (option dropdown, command palette): renders the error's message as one
 * `fg.error` line.
 */
export function TypeaheadErrorBanner({ error }: TypeaheadErrorBannerProps) {
  return (
    <TypeaheadStatusBanner>
      <Text textStyle="xs" color="fg.error" truncate title={error.message}>
        {error.message}
      </Text>
    </TypeaheadStatusBanner>
  );
}
