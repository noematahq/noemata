import { Box, Card } from '@chakra-ui/react';
import { useContext } from 'react';
import { HIDE_LINK_REST_UNDERLINE } from '@noemata/ui';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementPanel } from '@noemata/frames/shared/blocks/nodes/blocks/panel/panel_element.ts';
import { ElevatedSurfaceContext } from '../elevated_surface_context.tsx';
import { TintedSurfaceContext, UNTINTED_SURFACE_STYLES } from '../tinted_surface.ts';
import { dimensionStyles } from '../util/dimension.ts';
import { BoxComponent } from '../box/box_component.tsx';
import { PanelTitleLink } from './panel_title_link.tsx';

export const PanelComponent: ComponentElement<ElementPanel> = (props) => {
  const { chrome, link, padding, elevatedPadding, gap, justifyContent, width, height, overflow } =
    props;
  const { title, description, aside, actions, body } = props.children;
  const heading = (
    <>
      {title ? (
        <Card.Title minW="0" truncate padding="none" fontWeight="medium" color="inherit">
          {title}
        </Card.Title>
      ) : null}
    </>
  );

  // On a drawer body or another panel, the panel drops its background and
  // border. Its inset comes from `elevatedPadding`, which defaults to `none`;
  // the header and gap stay the same. At the top level, the panel keeps the
  // recipe's default `outline`. The panel marks its subtree as elevated, so a
  // nested panel also drops its background and border. `chrome: false` drops
  // them at any level.
  const elevated = useContext(ElevatedSurfaceContext);
  const plain = !chrome || elevated;
  const inset = elevated ? (elevatedPadding ?? padding) : padding;

  // The header carries the title, the description affordance, and/or the aside
  // slot. Rendering it whenever any is present keeps a bare panel header-less,
  // while still reserving the top-right corner for the aside (so it never
  // overlaps the body). Layout is managed explicitly: the root owns the inset
  // (`padding`) and the header↔body spacing (`gap`) as a flex column, so each
  // slot resets the Card recipe's own padding to avoid double-padding. The
  // title group takes the free space and pushes the aside to the right edge;
  // the aside keeps its intrinsic width, so a narrow panel truncates the title,
  // never the controls.
  const hasHeader = Boolean(title) || Boolean(description) || Boolean(aside) || Boolean(actions);

  // A card paints its own neutral surface, so it drops a surrounding tint; a
  // plain panel paints nothing and keeps it.
  const tint = useContext(TintedSurfaceContext);
  // Links on a painted panel drop their resting underline. A plain panel sits
  // on the surrounding surface and inherits its link style.
  return (
    <ElevatedSurfaceContext.Provider value={true}>
      <TintedSurfaceContext.Provider value={plain ? tint : null}>
        <Card.Root
          variant={plain ? 'plain' : undefined}
          css={plain ? undefined : { ...UNTINTED_SURFACE_STYLES, ...HIDE_LINK_REST_UNDERLINE }}
          minW="0"
          {...dimensionStyles(width, height)}
          display="flex"
          flexDirection="column"
          justifyContent={justifyContent}
          overflow="hidden"
          padding={inset}
          gap={gap}
        >
          {hasHeader ? (
            <Card.Header
              flexShrink="0"
              flexDirection="row"
              alignItems="center"
              gap="sm"
              padding="none"
            >
              {/* `flex: 1` gives the title group a zero basis, so with a wide
                aside it would win no space at all and the title would vanish
                entirely. A floor — only when there is a title to show — makes
                the aside shrink first; the title then truncates within it. */}
              <Box
                flex="1"
                minW={title ? 'panelTitleMin' : '0'}
                display="flex"
                alignItems="center"
                gap="sm"
              >
                {title && link !== undefined ? (
                  // The description stays outside the link so its tooltip
                  // trigger is not inside an anchor.
                  <PanelTitleLink to={link}>{heading}</PanelTitleLink>
                ) : (
                  heading
                )}
                {description}
              </Box>
              {aside ? (
                // Sibling of the title group, so header controls inherit neither
                // the heading typography nor its truncation. It may shrink, but
                // only as far as its controls allow: a flex item's default
                // `min-width: auto` floors each at its content, so intrinsically
                // sized controls (a switch, a link) hold their width. Only an item
                // that sets `minWidth: 0` gives space back to the title: the option
                // control, a badge (which then truncates), and the `@block/tooltip`
                // trigger around a badge.
                <Box data-testid="panel-aside" minW="0" display="flex" alignItems="center" gap="sm">
                  {aside}
                </Box>
              ) : null}
              {actions ? (
                // Controls the body's block owns (a table's column selector),
                // after the authored aside and sized to their content.
                <Box data-testid="panel-actions" flexShrink="0" display="flex" alignItems="center">
                  {actions}
                </Box>
              ) : null}
            </Card.Header>
          ) : null}
          {/* With `justifyContent`, the box takes its content height so the
            root can distribute free space around the header and body.
            Otherwise, the box fills the height below the header. */}
          <Card.Body
            flex={justifyContent ? '0 1 auto' : '1'}
            minH="0"
            display="flex"
            flexDirection="column"
            padding="none"
          >
            <BoxComponent
              padding="none"
              {...(justifyContent === undefined && { height: 'fill' })}
              overflow={overflow}
            >
              {body}
            </BoxComponent>
          </Card.Body>
        </Card.Root>
      </TintedSurfaceContext.Provider>
    </ElevatedSurfaceContext.Provider>
  );
};
