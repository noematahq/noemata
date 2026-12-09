import { Text } from '@chakra-ui/react';

/**
 * Shows a file path, truncating the directory before the file name when space
 * is limited. The `title` attribute retains the full path.
 */
export function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  const directory = slash === -1 ? '' : path.slice(0, slash + 1);
  const name = slash === -1 ? path : path.slice(slash + 1);
  return (
    <Text as="span" display="flex" flex="1" minW="0" title={path}>
      <Text as="span" color="fg.muted" minW="0" truncate>
        {directory}
      </Text>
      <Text as="span" flexShrink={0} maxW="100%" truncate>
        {name}
      </Text>
    </Text>
  );
}
