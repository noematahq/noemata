import { HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { LuTriangleAlert } from 'react-icons/lu';
import type { PublishObjects } from './publish_types.ts';

/** Lists the files whose objects the publication preview could not compare. */
export function PublishUnresolved({ files }: { files: PublishObjects['unresolved'] }) {
  if (files.length === 0) {
    return null;
  }
  return (
    <Stack gap="sm">
      {files.map((file) => (
        <HStack key={`${file.revision}:${file.path}:${file.message}`} gap="sm" alignItems="start">
          <Icon boxSize="4" color="fg.warning">
            <LuTriangleAlert />
          </Icon>
          <Stack gap="none">
            <Text>{`Changes in ${file.path} are unknown`}</Text>
            <Text color="fg.muted">{`${file.revision} revision: ${file.message}`}</Text>
          </Stack>
        </HStack>
      ))}
    </Stack>
  );
}
