import { Box } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { outlineRule } from '../../ui/rule.ts';
import { EditableFileHandle } from './editable_file_handle.ts';
import type { FileConflict } from './editor_store.ts';
import { FileTabs } from './file_tabs.tsx';

const meta = preview.meta({
  title: 'Editor/File tabs',
  component: FileTabs,
  parameters: { layout: 'padded' },
});

function buildHandles(paths: string[], dirty: string[]): Map<string, EditableFileHandle> {
  const map = new Map<string, EditableFileHandle>();
  for (const path of paths) {
    const handle = new EditableFileHandle(path, '{\n  "title": "Example"\n}', { type: 'writable' });
    if (dirty.includes(path)) {
      handle.doc.getText('root').insert(0, ' ');
    }
    map.set(path, handle);
  }
  return map;
}

function TabsStory({
  paths,
  dirty = [],
  conflicts = new Map(),
}: {
  paths: string[];
  dirty?: string[];
  conflicts?: ReadonlyMap<string, FileConflict>;
}) {
  const handles = useMemo(() => buildHandles(paths, dirty), [paths, dirty]);
  const [openPaths, setOpenPaths] = useState(paths);
  const [activePath, setActivePath] = useState<string | null>(paths[0] ?? null);

  return (
    <Box maxW="lg" {...outlineRule('border')} borderRadius="md" overflow="hidden">
      <FileTabs
        openPaths={openPaths}
        activePath={activePath}
        handles={handles}
        conflicts={conflicts}
        onSelect={setActivePath}
        onClose={(path) => setOpenPaths((current) => current.filter((p) => p !== path))}
      />
    </Box>
  );
}

export const Single = meta.story({
  render: () => <TabsStory paths={['@frames/services/index.frame.json']} />,
});

export const Several = meta.story({
  render: () => (
    <TabsStory
      paths={[
        '@frames/services/index.frame.json',
        '@frames/services/detail.page.json',
        '@frames/services/columns.templates.json',
      ]}
    />
  ),
});

/** Same basename across folders → labels keep their distinguishing parent. */
export const DisambiguatedLabels = meta.story({
  render: () => (
    <TabsStory
      paths={[
        '@frames/services/index.frame.json',
        '@frames/hosts/index.frame.json',
        '@frames/logs/index.frame.json',
      ]}
    />
  ),
});

export const UnsavedAndConflict = meta.story({
  render: () => (
    <TabsStory
      paths={[
        '@frames/services/index.frame.json',
        '@frames/hosts/index.frame.json',
        '@frames/logs/index.frame.json',
      ]}
      dirty={['@frames/hosts/index.frame.json']}
      conflicts={
        new Map<string, FileConflict>([
          ['@frames/logs/index.frame.json', { type: 'modified', theirContents: '{}' }],
        ])
      }
    />
  ),
});
