import { Stack } from '@chakra-ui/react';
import { FilePath } from '../../components/file_change_list/file_path.tsx';
import { outlineRule } from '../../ui/rule.ts';
import { LOCAL_FILES_TITLE } from './publish_labels.ts';
import { PublishSection } from './publish_section.tsx';

/**
 * Lists local files, which remain in the workspace and are not published.
 */
export function PublishLocalFiles({
  paths,
  open,
  onOpenChange,
}: {
  paths: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <PublishSection
      title={LOCAL_FILES_TITLE}
      count={paths.length}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Stack gap="xs" paddingX="md" paddingY="sm" color="fg.muted" {...outlineRule('border')}>
        {paths.map((path) => (
          <FilePath key={path} path={path} />
        ))}
      </Stack>
    </PublishSection>
  );
}
