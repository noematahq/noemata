import { Box, Combobox, Portal, createListCollection } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import { LuChevronDown } from 'react-icons/lu';
import castArray from 'lodash-es/castArray.js';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementOption,
  ElementOptionItem,
} from '@noemata/frames/shared/blocks/nodes/blocks/option/option_element.ts';
import { TypeaheadRowContent } from '../../typeahead/typeahead_row_content.tsx';
import { TypeaheadLoadingIndicator } from '../../typeahead/typeahead_loading_indicator.tsx';
import { TypeaheadEmptyState, TypeaheadErrorBanner } from '../../typeahead/typeahead_status.tsx';
import { InputAdornment } from '../../typeahead/input_adornment.tsx';
import {
  TYPEAHEAD_ROW_HEIGHT,
  TYPEAHEAD_ROW_LINE_HEIGHT,
} from '../../typeahead/typeahead_row_metrics.ts';
import { DataIcon } from '../util/data_icon.tsx';
import { dimensionStyles } from '../util/dimension.ts';

/**
 * Control-width dropdown, sitting just under the trigger so the two read as one
 * control while open — the same gutter the timerange picker's popover uses; the
 * surface styling lives in `combobox_recipe.ts`. An icon-only trigger is
 * icon-sized, so its dropdown keeps its own width (`minW` on the content)
 * instead of matching the trigger.
 *
 * The gutter is a raw pixel offset the positioner applies, not a spacing token.
 */
/** A -1px gutter overlaps the dropdown's top border with the field's bottom border. */
const COMBOBOX_POSITIONING = { gutter: -1, sameWidth: true } as const;
const ICON_ONLY_POSITIONING = { gutter: -1 } as const;

/** Icon-only trigger fallback when the selection carries no icon of its own. */
const ICON_ONLY_FALLBACK_ICON = 'chevrons-up-down';

/**
 * Keyboard auto-scroll for the highlighted item. zag's built-in handler only
 * scrolls the `content` element, but our list scrolls in an inner box (so the
 * error banner can sit outside the scroll area), so we scroll the item into
 * view ourselves — `block: 'nearest'` walks up to that inner box.
 */
const scrollHighlightedIntoView = ({ getElement }: { getElement: () => HTMLElement | null }) => {
  getElement()?.scrollIntoView({ block: 'nearest' });
};

/** Display text for an item: `title` wins, falling back to `value`. */
function itemLabel(item: ElementOptionItem): string {
  return item.title ?? item.value;
}

export const OptionComponent: ComponentElement<ElementOption> = (props) => {
  // `open`/`setOpen` are controlled by the reducer (which also uses `open` to
  // gate lazy option compilation). zag keeps the list open while the input is
  // focused — it only closes on a true outside pointerdown or selection, and
  // notably does NOT close on an empty collection — so a plain `onOpenChange` →
  // `setOpen` gives the desired "list always visible while focused (loading /
  // no results / results)" behaviour without us fighting its focus management.
  const {
    placeholder,
    searchPlaceholder,
    emptyLabel,
    input,
    setInput,
    selected,
    setSelected,
    multiple,
    options,
    search,
    clearable,
    display,
    loading,
    error,
    open,
    setOpen,
    width,
    height,
    padding,
  } = props;

  const searchable = search !== 'none';
  const iconOnly = display === 'icon_only';

  const [localInput, setLocalInput] = useState(input);

  // Drop the unselected sentinel (`''`, the single-select default) so zag sees
  // a truly empty value — otherwise the clear trigger stays visible after
  // clearing.
  const selectedValues = useMemo(() => {
    return castArray(selected ?? []).filter((value) => value !== '');
  }, [selected]);

  const byValue = useMemo(() => {
    return new Map(options.map((item) => [item.value, item]));
  }, [options]);

  const trimmedFilter = localInput.trim().toLowerCase();
  const visibleOptions = useMemo(() => {
    if (search !== 'client' || !open || !trimmedFilter) {
      return options;
    }
    return options.filter((item) => {
      return itemLabel(item).toLowerCase().includes(trimmedFilter);
    });
  }, [options, search, open, trimmedFilter]);

  // Memoize so the collection identity is stable across the re-renders the open
  // round-trip causes — a fresh collection each render churns zag's internal
  // CHILDREN_CHANGE tracking.
  const collection = useMemo(
    () =>
      createListCollection<ElementOptionItem>({
        items: visibleOptions,
        itemToValue(item) {
          return item.value;
        },
        itemToString(item) {
          return itemLabel(item);
        },
      }),
    [visibleOptions],
  );

  // While closed (and as the open-state placeholder) the trigger shows the
  // selection. Values map back to their item's display text where the items
  // are resolved — always the case for a sync source; a value from a lazy
  // source that hasn't resolved yet shows as-is.
  const selectedLabel = useMemo(() => {
    const labels = selectedValues.map((value) => {
      const item = byValue.get(value);
      return item ? itemLabel(item) : value;
    });
    return labels.join(', ');
  }, [selectedValues, byValue]);

  // Single-select only: the selected item's icon rides along in the trigger.
  // A multi selection is a joined text list, which has no place for per-item
  // icons.
  const selectedIcon = multiple ? undefined : byValue.get(selectedValues[0] ?? '')?.icon;

  // Icon-only display always shows exactly one glyph and never any text.
  const triggerIcon = iconOnly ? (selectedIcon ?? ICON_ONLY_FALLBACK_ICON) : selectedIcon;

  const hasSelection = selectedValues.length > 0;

  // What the trigger reads as the current state: the selection, or — when
  // empty — the `emptyLabel` naming what emptiness means ("All services"),
  // rendered as a value rather than a muted prompt.
  const stateLabel = selectedLabel || (emptyLabel ?? '');

  // While open, the input is the filter text (searchable only); while closed it
  // reflects the selection. An icon-only trigger shows no text at all.
  const displayValue = iconOnly ? '' : open && searchable ? localInput : stateLabel;

  // While open and filtering, keep context visible: the current state, or the
  // search input's own placeholder when nothing is selected.
  const effectivePlaceholder = ((): string | undefined => {
    if (iconOnly) {
      return undefined;
    }
    if (open && searchable) {
      return stateLabel || searchPlaceholder || placeholder;
    }
    if (hasSelection || emptyLabel != null) {
      return undefined;
    }
    return placeholder;
  })();

  return (
    <Combobox.Root
      collection={collection}
      multiple={multiple}
      openOnClick
      padding={padding}
      positioning={iconOnly ? ICON_ONLY_POSITIONING : COMBOBOX_POSITIONING}
      scrollToIndexFn={scrollHighlightedIntoView}
      readOnly={!setSelected}
      value={selectedValues}
      // `2xs` is the control's *preferred* width, not a floor: `minWidth: 0`
      // lets it shrink where the row is tight — sharing a panel header with the
      // title — and the input truncates its own text rather than the control
      // pushing the title out of the row. An authored `width` still wins, so
      // the dimension styles come last.
      width={iconOnly ? 'fit-content' : '2xs'}
      minWidth={iconOnly ? undefined : 0}
      {...dimensionStyles(width, height)}
      onValueChange={(details) => {
        const nextValues = details.value;
        if (multiple) {
          setSelected?.(nextValues);
          setInput('');
          setLocalInput('');
          return;
        }
        setSelected?.(nextValues[0] ?? '');
      }}
      inputValue={displayValue}
      onInputValueChange={(details) => {
        // Non-searchable: the input is read-only, but zag still echoes value
        // changes (e.g. writing the selected label on select) — never let those
        // leak into the search binding.
        if (!searchable) {
          return;
        }
        setLocalInput(details.inputValue);
        setInput(details.inputValue);
      }}
      open={open}
      onOpenChange={(details) => {
        // Opening resets the filter (matching the timerange picker), so the
        // list starts unfiltered and the selection shows as the placeholder.
        if (details.open) {
          setLocalInput('');
          setInput('');
        }
        setOpen(details.open);
      }}
    >
      <Combobox.Control>
        {triggerIcon != null && (
          <InputAdornment side={iconOnly ? 'center' : 'start'}>
            <DataIcon name={triggerIcon} />
          </InputAdornment>
        )}
        {/* Icon-only: the input collapses to a square (the recipe's own height
            var) that just hosts the icon adornment and the open/close click. */}
        <Combobox.Input
          placeholder={effectivePlaceholder}
          // No `bg` here: the combobox recipe's `outline` variant fills the
          // input with `bg.panel`, so the field reads as the same filled
          // control as the timerange trigger rather than going transparent
          // against the page.
          // Without this the input's intrinsic text width floors the control
          // and the shrink above never takes effect. Once it can shrink past
          // its text, ellipsis marks the cut instead of a hard clip.
          minW="0"
          textOverflow="ellipsis"
          readOnly={!searchable}
          cursor={!searchable || !open ? 'pointer' : undefined}
          ps={iconOnly ? '0' : triggerIcon != null ? '2xl' : undefined}
          aria-label={iconOnly ? placeholder : undefined}
          css={iconOnly ? { width: 'var(--combobox-input-height)' } : undefined}
        />
        {!iconOnly && (
          <Combobox.IndicatorGroup>
            <TypeaheadLoadingIndicator visible={loading} />
            {clearable && <Combobox.ClearTrigger />}
            <Combobox.Trigger>
              <LuChevronDown />
            </Combobox.Trigger>
          </Combobox.IndicatorGroup>
        )}
      </Combobox.Control>
      <Portal>
        <Combobox.Positioner>
          {/* Content is the bordered surface; it doesn't scroll. The items
              scroll in an inner box so the error banner stays pinned outside
              the scroll area at the bottom. An icon-only trigger can't size
              the dropdown (no sameWidth), so the content carries a min width. */}
          <Combobox.Content overflowY="hidden" minW={iconOnly ? 'dropdownMinWidth' : undefined}>
            <Box flex="1" overflowY="auto" css={{ minHeight: 0 }}>
              {collection.items.map((item) => (
                <Combobox.Item
                  key={item.value}
                  item={item}
                  layerStyle="optionRow"
                  px="sm"
                  lineHeight={TYPEAHEAD_ROW_LINE_HEIGHT}
                  css={{ height: TYPEAHEAD_ROW_HEIGHT.compact }}
                >
                  <TypeaheadRowContent
                    compact
                    icon={item.icon != null ? <DataIcon name={item.icon} /> : undefined}
                    label={itemLabel(item)}
                    endContent={<Combobox.ItemIndicator />}
                  />
                </Combobox.Item>
              ))}
              {/* `Combobox.Empty` renders only when the collection is empty and
                  carries the `[data-part=empty]` marker — without it Chakra's
                  combobox hides an empty content (opacity 0), so the list would
                  vanish instead of showing "Loading…" / "No results". */}
              <Combobox.Empty>
                <TypeaheadEmptyState isLoading={loading} emptyLabel="No results" />
              </Combobox.Empty>
            </Box>
            {error && <TypeaheadErrorBanner error={error} />}
          </Combobox.Content>
        </Combobox.Positioner>
      </Portal>
    </Combobox.Root>
  );
};
