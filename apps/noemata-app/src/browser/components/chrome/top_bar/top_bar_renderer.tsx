import { Fragment } from 'react';
import { Box, Breadcrumb, Flex, Menu, Portal, IconButton } from '@chakra-ui/react';
import { LuChevronDown } from 'react-icons/lu';
import type { Crumb } from './top_bar_context.tsx';
import { useStores, useStoreSnapshot } from './top_bar_hooks.ts';
import { useFitsWidth } from './use_fits_width.ts';

/**
 * Renders the breadcrumb trail in the leading region of the top bar, from the
 * crumbs registered by `TopBarScope`. The way back to the home page is the
 * rail's logo, not a root crumb here. `TopBar` renders page controls separately
 * in the trailing cluster.
 *
 * Measures the full trail against the space available beside the trailing
 * button cluster. When the trail is wider, its ancestors move into a menu beside the
 * current crumb. The current crumb truncates if it still exceeds that space.
 */
export function TopBarRenderer() {
  const stores = useStores();
  const crumbs = useStoreSnapshot(stores.crumbs);
  const { containerRef, contentRef, fits } = useFitsWidth();
  const collapse = !fits && crumbs.length > 1;

  return (
    <Flex ref={containerRef} align="center" minW={0} position="relative">
      {/* Measure the full trail at its natural width without adding page scroll. */}
      <Box aria-hidden position="absolute" width="0" height="0" overflow="hidden">
        <Box ref={contentRef} width="max-content">
          <FullTrail crumbs={crumbs} interactive={false} />
        </Box>
      </Box>
      {collapse ? <CollapsedTrail crumbs={crumbs} /> : <FullTrail crumbs={crumbs} interactive />}
    </Flex>
  );
}

/**
 * Renders every crumb on one line. The current crumb truncates when the trail
 * has no ancestors left to collapse. A non-interactive trail renders ancestor
 * labels as text for measurement.
 */
function FullTrail({ crumbs, interactive }: { crumbs: readonly Crumb[]; interactive: boolean }) {
  return (
    <Breadcrumb.Root minW={0}>
      <Breadcrumb.List flexWrap="nowrap" whiteSpace="nowrap">
        {crumbs.map((crumb, i) => {
          const isLast = i === crumbs.length - 1;
          return (
            <Fragment key={i}>
              <Breadcrumb.Item minW={isLast ? 0 : undefined} flexShrink={isLast ? 1 : 0}>
                {isLast || !crumb.href || !interactive ? (
                  <Breadcrumb.CurrentLink truncate={isLast}>{crumb.label}</Breadcrumb.CurrentLink>
                ) : (
                  // The global link interceptor routes this anchor like
                  // `@element/link`. Crumb hrefs include the ambient timerange
                  // query string, which the router's `to` treats as part of
                  // the path.
                  <Breadcrumb.Link href={crumb.href}>{crumb.label}</Breadcrumb.Link>
                )}
              </Breadcrumb.Item>
              {!isLast && <Breadcrumb.Separator flexShrink={0} />}
            </Fragment>
          );
        })}
      </Breadcrumb.List>
    </Breadcrumb.Root>
  );
}

/** The ancestors behind an overflow menu, next to the current crumb. */
function CollapsedTrail({ crumbs }: { crumbs: readonly Crumb[] }) {
  const ancestors = crumbs.slice(0, -1);
  const current = crumbs[crumbs.length - 1];
  return (
    <Breadcrumb.Root minW={0}>
      <Breadcrumb.List flexWrap="nowrap">
        <Breadcrumb.Item flexShrink={0}>
          <Menu.Root positioning={{ placement: 'bottom-start' }}>
            <Menu.Trigger asChild>
              <IconButton aria-label="Show ancestor pages" size="xs" variant="ghost">
                <LuChevronDown />
              </IconButton>
            </Menu.Trigger>
            <Portal>
              <Menu.Positioner>
                <Menu.Content minW="dropdownMinWidth">
                  {ancestors.map((crumb, i) =>
                    crumb.href ? (
                      <Menu.Item key={i} value={crumb.href} asChild>
                        <a href={crumb.href}>{crumb.label}</a>
                      </Menu.Item>
                    ) : (
                      <Menu.Item key={i} value={`crumb-${i}`} disabled>
                        {crumb.label}
                      </Menu.Item>
                    ),
                  )}
                </Menu.Content>
              </Menu.Positioner>
            </Portal>
          </Menu.Root>
        </Breadcrumb.Item>
        <Breadcrumb.Item minW={0}>
          <Breadcrumb.CurrentLink truncate>{current.label}</Breadcrumb.CurrentLink>
        </Breadcrumb.Item>
      </Breadcrumb.List>
    </Breadcrumb.Root>
  );
}
