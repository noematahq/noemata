import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/drawer',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'Open settings',
          icon: 'settings',
          click: {
            '@block/drawer': {
              title: 'Settings',
              description: 'Adjust your preferences',
              '@block/column': {
                items: [
                  { '@block/text': 'Theme' },
                  { '@block/text': 'Notifications' },
                  { '@block/text': 'Account' },
                ],
              },
            },
          },
        },
      }}
    />
  ),
});

export const Pushable = meta.story({
  name: 'Pushable cascade',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'Open level 1',
          click: {
            '@block/drawer': {
              title: 'Level 1',
              size: 'sm',
              '@block/column': {
                items: [
                  { '@block/text': 'Level 1 body' },
                  {
                    '@block/button': {
                      title: 'Open level 2',
                      click: {
                        '@block/drawer': {
                          title: 'Level 2',
                          size: 'sm',
                          '@block/column': {
                            items: [
                              { '@block/text': 'Level 2 body' },
                              {
                                '@block/button': {
                                  title: 'Open level 3',
                                  click: {
                                    '@block/drawer': {
                                      title: 'Level 3',
                                      size: 'sm',
                                      '@block/text': 'Level 3 body',
                                    },
                                  },
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      }}
    />
  ),
});

export const MixedSizes = meta.story({
  name: 'Cascade of mixed sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'Open md',
          click: {
            '@block/drawer': {
              title: 'Medium (28rem)',
              size: 'md',
              '@block/column': {
                items: [
                  { '@block/text': 'Each panel sits flush against the one on top of it.' },
                  {
                    '@block/button': {
                      title: 'Open 2xs',
                      click: {
                        '@block/drawer': {
                          title: 'Extra extra small (18rem)',
                          size: '2xs',
                          '@block/column': {
                            items: [
                              { '@block/text': 'Narrower than its parent.' },
                              {
                                '@block/button': {
                                  title: 'Open sm',
                                  click: {
                                    '@block/drawer': {
                                      title: 'Small (24rem)',
                                      size: 'sm',
                                      '@block/text': 'Wider again — no gap, no overlap.',
                                    },
                                  },
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      }}
    />
  ),
});

export const WithExplicitBody = meta.story({
  name: 'Body via explicit `block` slot',
  render: () => (
    <ElementStory
      block={{
        '@block/button': {
          title: 'Open',
          click: {
            '@block/drawer': {
              title: 'Filters',
              block: { '@block/text': 'Filter controls go here.' },
            },
          },
        },
      }}
    />
  ),
});
