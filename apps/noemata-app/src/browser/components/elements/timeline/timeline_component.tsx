import { Box } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementTimeline } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { TimelineFeed } from './timeline_feed.tsx';
import { TimelineRail } from './timeline_rail.tsx';

/**
 * Renders `@element/timeline` — the wide rail or the tall feed, picked by
 * `layout`. The detail child (the item-scoped drawer) stays mounted through
 * the empty state too, so an open drawer can still write its close back into
 * the block.
 */
export const TimelineComponent: ComponentElement<ElementTimeline> = (props) => {
  const {
    layout,
    items,
    labels,
    chips,
    fy,
    domain,
    pendingDefers = false,
    tall,
    onItemClick,
    onLabelClick,
    itemAriaHasPopup,
    labelAriaHasPopup,
    selectedIndex,
    selectedLabelIndex,
    onMoreClick,
    moreAriaHasPopup,
    children,
  } = props;

  return (
    <Box width="100%" height="100%" minHeight="16" display="flex" flexDirection="column">
      {children?.empty ? (
        <Box flex="1">{children.empty}</Box>
      ) : layout === 'tall' && tall !== undefined ? (
        <TimelineFeed
          items={items}
          domain={domain}
          pendingDefers={pendingDefers}
          tall={tall}
          onItemClick={onItemClick}
          itemAriaHasPopup={itemAriaHasPopup}
          selectedIndex={selectedIndex}
          itemLinks={children?.itemLinks}
          appends={children?.appends}
          onMoreClick={onMoreClick}
          moreAriaHasPopup={moreAriaHasPopup}
        />
      ) : (
        <TimelineRail
          items={items}
          labels={labels}
          chips={chips}
          fy={fy}
          domain={domain}
          onItemClick={onItemClick}
          onLabelClick={onLabelClick}
          itemAriaHasPopup={itemAriaHasPopup}
          labelAriaHasPopup={labelAriaHasPopup}
          itemLinks={children?.itemLinks}
          labelLinks={children?.labelLinks}
          selectedIndex={selectedIndex}
          selectedLabelIndex={selectedLabelIndex}
        />
      )}
      <div hidden>{children?.detail}</div>
      <div hidden>{children?.labelDetail}</div>
      <div hidden>{children?.more}</div>
    </Box>
  );
};
