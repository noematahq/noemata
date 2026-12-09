import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElevatedSurfaceContext } from '../elevated_surface_context.tsx';
import { ElementStory } from '../testing/element_story.tsx';
import { outlineRule } from '../../../ui/rule.ts';

const meta = preview.meta({
  title: '@element/panel',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: 'Panel Title',
          '@block/text': 'Panel body content',
        },
      }}
    />
  ),
});

export const WithIcon = meta.story({
  name: 'With icon',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: { text: 'Workflows', icon: 'workflow' },
          description: 'Scheduled and triggered workflows of this deployment.',
          '@block/text': 'Panel body content',
        },
      }}
    />
  ),
});

export const WithDescription = meta.story({
  name: 'With description',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: 'Settings',
          description: 'Manage your application settings here.',
          '@block/text': 'Settings content',
        },
      }}
    />
  ),
});

export const WithAside = meta.story({
  name: 'With aside (header switcher)',
  render: () => (
    // Contract rule 7: controls live in the header of the panel they modify.
    // The flex-1 title truncates on narrow widths; the switcher keeps its
    // intrinsic width at the right edge.
    <Box w="md">
      <ElementStory
        block={{
          '@block/panel': {
            title: 'Throughput with a title long enough to truncate',
            description: 'Breakdown switcher lives in the header, not a detached row.',
            aside: {
              '@block/option': {
                single: {
                  placeholder: 'Break down by',
                  options: [{ value: 'None' }, { value: 'By disk' }, { value: 'By direction' }],
                },
              },
            },
            '@block/text': 'Chart body would render here.',
          },
        }}
      />
    </Box>
  ),
});

export const WithLink = meta.story({
  name: 'With link',
  render: () => (
    <Box w="md">
      <ElementStory
        block={{
          '@block/panel': {
            title: { text: 'Services', icon: 'server' },
            description: 'Services that handled a request in the window.',
            aside: {
              '@block/option': {
                single: {
                  placeholder: 'Break down by',
                  options: [{ value: 'None' }, { value: 'By region' }],
                },
              },
            },
            link: { to: '/services' },
            '@block/text': 'Table body would render here.',
          },
        }}
      />
    </Box>
  ),
});

export const NoTitle = meta.story({
  name: 'No title',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          '@block/text': 'Panel body with no header',
        },
      }}
    />
  ),
});

export const NoTitleWithDescription = meta.story({
  name: 'No title, with description',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          description: 'This panel has a description icon but no title.',
          '@block/text': 'Panel body with a floating description icon',
        },
      }}
    />
  ),
});

export const StyledTitle = meta.story({
  name: 'Styled title',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: { text: 'Active', color: 'success', weight: 'bold' },
          '@block/text': 'Panel with a styled title',
        },
      }}
    />
  ),
});

export const ExpressionTitle = meta.story({
  name: 'Expression title',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: { '@expr/literal': 'Dynamic Panel' },
          '@block/text': 'Content with dynamic title',
        },
      }}
    />
  ),
});

export const CustomPaddingAndGap = meta.story({
  name: 'Custom padding and gap',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: 'Roomy',
          description: 'Larger inset, wider header↔body gap.',
          padding: 'xl',
          gap: 'xl',
          '@block/text': 'Body sits further from the header and the card edge.',
        },
      }}
    />
  ),
});

export const TightPaddingAndGap = meta.story({
  name: 'Tight padding and gap',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: 'Compact',
          padding: 'xs',
          gap: 'xs',
          '@block/text': 'Minimal inset and header↔body gap.',
        },
      }}
    />
  ),
});

export const InsideDrawer = meta.story({
  name: 'Inside a drawer (flat chrome)',
  render: () => (
    // Emulates a drawer body: the surface is already `bg.panel`, so the panel
    // drops its own card background/border (drawer contract rule 6).
    <ElevatedSurfaceContext.Provider value={true}>
      <Box bg="bg.panel" {...outlineRule('border')} p="xl" w="md">
        <ElementStory
          block={{
            '@block/panel': {
              title: 'Inside a drawer',
              description: 'Card background and border are suppressed on the drawer surface.',
              '@block/text': 'Body content sits flat on the drawer panel.',
            },
          }}
        />
      </Box>
    </ElevatedSurfaceContext.Provider>
  ),
});

export const NestedPanels = meta.story({
  name: 'Nested panels (flat inner chrome)',
  render: () => (
    // A panel raises the surface for its own subtree, so the inner panel keeps
    // its header and spacing but drops the card background/border — no
    // card-on-card, at any depth and without knowing what encloses it.
    <Box w="md">
      <ElementStory
        block={{
          '@block/panel': {
            title: 'Outer panel',
            block: {
              '@block/panel': {
                title: 'Inner panel',
                '@block/text': 'Body content sits flat on the outer panel.',
              },
            },
          },
        }}
      />
    </Box>
  ),
});

export const NestedContent = meta.story({
  name: 'Nested content',
  render: () => (
    <ElementStory
      block={{
        '@block/panel': {
          title: 'Details',
          '@block/column': [
            { '@block/text': { text: 'Line 1', size: 'lg' } },
            { '@block/text': { text: 'Line 2', color: 'muted' } },
            { '@block/badge': { title: 'Status', color: 'info' } },
          ],
        },
      }}
    />
  ),
});

export const QuarterWidthStatusAside = meta.story({
  name: 'Quarter-width card with a status badge aside',
  render: () => (
    // A quarter of a 1440px grid: the title ellipsizes down to its floor and
    // the status badge truncates, so the header stays on one line inside the card.
    <Box display="flex" gap="md">
      {[366, 280, 200].map((width) => (
        <Box key={width} w={`${width}px`}>
          <ElementStory
            block={{
              '@block/panel': {
                title: 'Scheduler healthy?',
                description: 'Runs, failures and admission wait for scheduled workflows.',
                aside: {
                  '@block/tooltip': {
                    content:
                      "Derived from firing alerts and open recommendations from this pack's detection rules mapped to this card's domain.",
                    '@block/badge': {
                      title: '12 firing · 8 rec',
                      color: 'warning',
                      variant: 'status',
                    },
                  },
                },
                '@block/text': `${width}px wide`,
              },
            }}
          />
        </Box>
      ))}
    </Box>
  ),
});
