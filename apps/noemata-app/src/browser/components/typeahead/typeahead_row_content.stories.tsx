import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Badge, Box, Kbd, Stack, Text } from '@chakra-ui/react';
import { LuFile, LuHouse, LuTable } from 'react-icons/lu';
import { outlineRule } from '../../ui/rule.ts';
import { TypeaheadRowContent } from './typeahead_row_content.tsx';

const meta = preview.meta({
  title: 'Typeahead/RowContent',
  parameters: { layout: 'centered' },
});

/**
 * Frames each row at the width of a real popover so truncation and trailing
 * alignment read the way they do in the command modal / search dropdown.
 */
function RowFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Stack gap="sm" width="420px">
      <Text textStyle="caption">{title}</Text>
      <Box {...outlineRule('border')} bg="bg.panel">
        <Stack gap="none">{children}</Stack>
      </Box>
    </Stack>
  );
}

export const Densities = meta.story({
  name: 'Compact vs comfortable',
  render: () => (
    <Stack direction="row" gap="xl" align="start">
      <RowFrame title="comfortable — title top, description bottom">
        <Box paddingX="sm" paddingY="sm">
          <TypeaheadRowContent
            icon={<LuFile />}
            label="src/components/command/command_palette.tsx"
            description="apps › noemata-app › browser"
          />
        </Box>
        <Box paddingX="sm" paddingY="sm">
          <TypeaheadRowContent
            icon={<LuHouse />}
            label="Go to Home"
            endContent={<Kbd size="sm">⌘⇧H</Kbd>}
          />
        </Box>
      </RowFrame>

      <RowFrame title="compact — title left, description right">
        <Box paddingX="sm" paddingY="sm">
          <TypeaheadRowContent
            compact
            mono
            icon={<LuTable />}
            iconColor="purple.500"
            label="service_name"
            description="LowCardinality(String)"
            endContent={
              <Badge size="xs" variant="subtle" colorPalette="green">
                all
              </Badge>
            }
          />
        </Box>
        <Box paddingX="sm" paddingY="sm">
          <TypeaheadRowContent compact label="Last 15 minutes" />
        </Box>
      </RowFrame>
    </Stack>
  ),
});
