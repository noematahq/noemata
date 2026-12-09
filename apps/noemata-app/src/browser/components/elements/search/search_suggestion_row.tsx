import { Badge, Icon, Text } from '@chakra-ui/react';
import { TypeaheadRow } from '../../typeahead/typeahead_row.tsx';
import { KIND_STYLE } from './search_kind_style.ts';
import type { Suggestion } from './search_types.ts';

interface SuggestionRowProps {
  id: string;
  suggestion: Suggestion;
  /** The user-typed prefix to bold inside the label. */
  prefix: string;
  isHighlighted: boolean;
  onSelect: () => void;
}

/**
 * A single row in the suggestion popover, built on the shared
 * {@link TypeaheadRow}. Search-specific bits layered on top:
 * - Kind icon + colour (color-blind-safe pairing) via `KIND_STYLE`.
 * - Label, with any prefix-matching substring bolded.
 * - `all` badge for column suggestions that exist in every view table
 *   (see `Suggestion.crossTable`).
 * - Optional `detail` aligned right.
 *
 * Keyboard scroll-tracking, the interactive/selected treatment, and the
 * focus-preserving `onMouseDown` guard all come from `TypeaheadRow`.
 */
export function SuggestionRow({
  id,
  suggestion,
  prefix,
  isHighlighted,
  onSelect,
}: SuggestionRowProps) {
  const style = KIND_STYLE[suggestion.kind];
  const IconComponent = style.icon;

  return (
    <TypeaheadRow
      id={id}
      highlighted={isHighlighted}
      onSelect={onSelect}
      scrollIntoViewOnHighlight
      compact
      mono
      icon={
        <Icon size="sm" color={style.color} aria-label={style.ariaLabel}>
          <IconComponent />
        </Icon>
      }
      label={renderLabelWithPrefix(suggestion.label, prefix)}
      description={suggestion.detail}
      endContent={
        suggestion.crossTable ? (
          <Badge
            size="xs"
            variant="subtle"
            colorPalette="green"
            title="Exists in every table in the view"
          >
            all
          </Badge>
        ) : undefined
      }
    />
  );
}

/**
 * Bolds the substring of `label` that case-insensitively matches
 * `prefix` at position 0. Only matches at the start — partial matches
 * mid-label are not bolded (would be visually noisy and most
 * completion providers prefix-filter anyway).
 */
function renderLabelWithPrefix(label: string, prefix: string) {
  if (!prefix) {
    return label;
  }
  const lower = label.toLowerCase();
  const prefixLower = prefix.toLowerCase();
  if (!lower.startsWith(prefixLower)) {
    return label;
  }
  return (
    <>
      <Text as="span" fontWeight="bold">
        {label.slice(0, prefix.length)}
      </Text>
      {label.slice(prefix.length)}
    </>
  );
}
