import { Center, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { useMemo } from 'react';
import { LuFileCode } from 'react-icons/lu';
import type {
  RunInspectable,
  RunSourceLocation,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { splitPath } from './split_path.ts';
import { TabEmptyState } from './tab_empty_state.tsx';

interface FileEntry {
  path: string;
  /** Number of inspectables authored in this file. */
  count: number;
}

/** Counts every inspectable's source file, in tree order. */
function collectFiles(inspectables: RunInspectable[]): FileEntry[] {
  const counts = new Map<string, number>();
  const visit = (node: RunInspectable) => {
    if (node.source) {
      counts.set(node.source.path, (counts.get(node.source.path) ?? 0) + 1);
    }
    node.children.forEach(visit);
  };
  inspectables.forEach(visit);
  return [...counts].map(([path, count]) => ({ path, count }));
}

export interface FilesTabProps {
  inspectables: RunInspectable[];
  onOpenSource(location: Pick<RunSourceLocation, 'path' | 'line'>): void;
}

/**
 * The Files tab: every source file the frame's inspectables resolve to, as
 * rows linking into the file panel.
 */
export function FilesTab({ inspectables, onOpenSource }: FilesTabProps) {
  const files = useMemo(() => collectFiles(inspectables), [inspectables]);

  if (files.length === 0) {
    return <TabEmptyState>No source files resolved.</TabEmptyState>;
  }

  return (
    <Stack padding="lg" gap="xs">
      {files.map((file) => {
        const { directory, name } = splitPath(file.path);
        return (
          <HStack
            key={file.path}
            as="button"
            layerStyle="interactive"
            padding="md"
            gap="md"
            width="100%"
            textAlign="left"
            onClick={() => onOpenSource({ path: file.path })}
          >
            <Center boxSize="9" bg="bg.muted" flexShrink={0}>
              <Icon size="sm" color="fg.muted">
                <LuFileCode />
              </Icon>
            </Center>
            <Stack gap="xs" minW="0" flexGrow={1}>
              <Text fontFamily="mono" fontSize="sm" fontWeight="medium" truncate>
                {name}
              </Text>
              {directory ? (
                <Text fontSize="xs" color="fg.subtle" truncate>
                  {directory}
                </Text>
              ) : null}
            </Stack>
            <Text fontSize="xs" color="fg.subtle" flexShrink={0}>
              {file.count} {file.count === 1 ? 'inspectable' : 'inspectables'}
            </Text>
          </HStack>
        );
      })}
    </Stack>
  );
}
