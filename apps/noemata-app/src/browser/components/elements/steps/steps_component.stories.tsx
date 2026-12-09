import { Box } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/steps',
  component: ElementStory,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <Box width="640px">
        <Story />
      </Box>
    ),
  ],
});

export const FirstStep = meta.story({
  name: 'First step current',
  render: () => (
    <ElementStory
      block={{
        '@block/steps': {
          current: 0,
          steps: [
            {
              title: 'Template',
              description: 'Choose the template the new entry uses.',
              '@block/table': {
                from: {
                  '@expr/data_table': {
                    Name: ['Error-rate alert', 'Latency burst'],
                    Description: [
                      'Alerts when the error rate exceeds a threshold.',
                      'Alerts when p99 latency rises sharply.',
                    ],
                  },
                },
                chrome: false,
                compact: true,
                columns: [{ title: 'Template', value: 'Name', description: 'Description' }],
                content_height: 'auto',
              },
            },
            { title: 'Entry', description: 'Choose the file and name for the new entry.' },
            { title: 'Configure', description: "Set the template's parameters." },
          ],
        },
      }}
    />
  ),
});

export const DoneStep = meta.story({
  name: 'Done step with an edit link',
  render: () => (
    <ElementStory
      block={{
        '@block/steps': {
          current: 1,
          steps: [
            {
              title: 'Template',
              edit: { frame_id: '+/manage/workflows/new' },
              '@block/text': { text: 'Error-rate alert', size: 'sm' },
            },
            {
              title: 'Entry',
              description: 'Choose the file and name for the new entry.',
              '@block/text': { text: 'The current step shows its block.', size: 'sm' },
            },
            { title: 'Configure', description: "Set the template's parameters." },
          ],
        },
      }}
    />
  ),
});
