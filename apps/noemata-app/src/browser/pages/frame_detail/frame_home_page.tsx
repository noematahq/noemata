import { Box, Code, Heading, Icon, Input, InputGroup, Text, VStack } from '@chakra-ui/react';
import { LuClock, LuSearch } from 'react-icons/lu';
import { useCommandContext } from '../../components/command/use_command_context.ts';
import { isFrameCommand } from '../../components/frame_command_search/create_frame_search_provider.tsx';
import { TypeaheadRow } from '../../components/typeahead/typeahead_row.tsx';
import { buildFrameHref } from './frame_url.ts';
import { useRecentFrames } from './use_recent_frames.ts';

/**
 * Landing page shown at the frames root (`/@frames`) when the workspace has no
 * `@frames/index.frame.json`: a way back into what the user last had open, and
 * a search bar for everything else.
 *
 * It deliberately does not list the workspace's frames. The navigation rail
 * beside it auto-expands here (on a wide viewport) and carries the whole tree,
 * so a catalog listing on the page would only duplicate it.
 */
export function FrameHomePage() {
  const { open } = useCommandContext();
  const { recents } = useRecentFrames();

  const openFrameSearch = () => open('', { filter: isFrameCommand, placeholder: 'Search frames…' });

  return (
    <Box
      height="100%"
      display="flex"
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      padding="xl"
    >
      <VStack gap="xl" width="full" maxWidth="lg" align="center">
        <VStack gap="sm" textAlign="center">
          <Heading size="md">Welcome to Noemata</Heading>
          <Text color="fg.muted">
            No home frame is configured yet. Add an <Code>@frames/index.frame.json</Code> to your
            workspace to customize this page.
          </Text>
        </VStack>

        <InputGroup
          width="full"
          startElement={
            <Icon size="sm">
              <LuSearch />
            </Icon>
          }
        >
          <Input
            readOnly
            value=""
            onFocus={openFrameSearch}
            onClick={openFrameSearch}
            placeholder="Search frames…"
            aria-label="Search frames"
            cursor="text"
          />
        </InputGroup>

        <VStack gap="xs" width="full" align="stretch">
          <Text textStyle="label" color="fg.muted" textTransform="uppercase">
            Recent
          </Text>
          {recents.length === 0 ? (
            <Text color="fg.muted">Frames you open show up here.</Text>
          ) : (
            <VStack gap="none" align="stretch">
              {recents.map((recent) => (
                // A context-free href: the home page has no timerange of its
                // own to carry onto the frame.
                <TypeaheadRow
                  key={recent.frameId}
                  inListbox={false}
                  href={buildFrameHref(recent.frameId)}
                  icon={<LuClock />}
                  label={recent.title}
                  description={recent.frameId}
                />
              ))}
            </VStack>
          )}
        </VStack>
      </VStack>
    </Box>
  );
}
