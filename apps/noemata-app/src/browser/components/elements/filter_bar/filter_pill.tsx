import { Box, chakra } from '@chakra-ui/react';
import { LuFilter, LuFilterX, LuX } from 'react-icons/lu';
import { filterSQL, type Filter } from '@noemata/frames/shared/blocks/runtime/filter_context.ts';
import {
  AttachedButton,
  AttachedIconButton,
  AttachedLabel,
} from '../../../ui/attached_controls.tsx';
import { ATTACHED_CONTROLS_CSS } from '../../../ui/attached_controls_css.ts';
import { Tooltip } from '../../../ui/tooltip.tsx';

/**
 * Display text for a pill: the filter's `label` when set, otherwise the
 * SQL text.
 */
function filterLabel(filter: Filter): string {
  return filter.label || filterSQL(filter) || 'filter';
}

/**
 * Whether the bar's predicate editor can round-trip this filter.
 *
 * A node-built expression — `@block/field_filter`'s `IN` list, a plot brush —
 * has no flat SQL form, so the editor would open on an empty input and a
 * commit would overwrite the contributor's predicate with whatever was typed.
 * Those pills stay a plain label: the control that registered them is where
 * they are edited, and the pill keeps its pause and remove segments.
 */
function isEditable(filter: Filter): boolean {
  return filterSQL(filter) !== '';
}

export interface FilterPillProps {
  filter: Filter;
  /** The bar's control tier — every segment takes it verbatim. */
  size: 'xs' | 'sm';
  /** Flip the filter's `disabled` flag (keeps the pill visible). */
  onToggleDisabled: () => void;
  /**
   * Open the bar's predicate editor seeded with this filter's SQL. Never
   * called for a filter with no flat SQL form (see {@link isEditable}).
   */
  onEdit: () => void;
  /** Remove the filter from the bar. */
  onRemove: () => void;
}

/**
 * One active filter: a funnel toggle (funnel-x while the filter is
 * paused), the label (clickable — opens the predicate editor — unless the
 * predicate {@link isEditable has no SQL form}), and a remove button — three
 * bordered segments attached into one control (shared collapsed seams, the
 * hovered/focused segment lifts to show its full border), at the bar's `size`
 * tier (`sm` matches the timerange trigger beside it in a query bar). A
 * disabled filter's pill renders semi-transparent — still present,
 * temporarily excluded from queries.
 */
export function FilterPill({ filter, size, onToggleDisabled, onEdit, onRemove }: FilterPillProps) {
  const label = filterLabel(filter);
  const disabled = filter.disabled === true;
  const editable = isEditable(filter);

  return (
    <Box
      display="inline-flex"
      alignItems="stretch"
      flexShrink={0}
      css={ATTACHED_CONTROLS_CSS}
      opacity={disabled ? 0.5 : undefined}
      transition="opacity var(--chakra-durations-fast) var(--chakra-easings-ease-out)"
    >
      <Tooltip openDelay={300} content={disabled ? 'Enable filter' : 'Disable filter'}>
        <AttachedIconButton
          aria-label={disabled ? `Enable filter: ${label}` : `Disable filter: ${label}`}
          aria-pressed={disabled}
          size={size}
          onClick={onToggleDisabled}
        >
          {disabled ? <LuFilterX /> : <LuFilter />}
        </AttachedIconButton>
      </Tooltip>
      {editable ? (
        <Tooltip openDelay={300} content="Edit filter">
          <AttachedButton
            aria-label={`Edit filter: ${label}`}
            size={size}
            px="sm"
            maxWidth="3xs"
            color={disabled ? 'fg.muted' : 'fg'}
            onClick={onEdit}
          >
            <chakra.span truncate>{label}</chakra.span>
          </AttachedButton>
        </Tooltip>
      ) : (
        <AttachedLabel
          size={size}
          px="sm"
          maxWidth="3xs"
          color={disabled ? 'fg.muted' : 'fg'}
          title={label}
        >
          <chakra.span truncate>{label}</chakra.span>
        </AttachedLabel>
      )}
      <Tooltip openDelay={300} content="Remove filter">
        <AttachedIconButton aria-label={`Remove filter: ${label}`} size={size} onClick={onRemove}>
          <LuX />
        </AttachedIconButton>
      </Tooltip>
    </Box>
  );
}
