import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { useState } from 'react';
import { FileDiffView } from '../file_diff/file_diff_view.tsx';
import { FileChangeList, type FileChange } from './file_change_list.tsx';
import { FileEditButton } from './file_edit_button.tsx';
import type { FileChangeSize } from './file_change_row.tsx';

const CHANGES: FileChange[] = [
  { path: '@frames/@opentelemetry/services/index.page.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/k8s/pods.frame.json', kind: 'added' },
  { path: '@frames/otel-demo/legacy.page.json', kind: 'deleted' },
];

const page = (title: string) =>
  `${JSON.stringify({ title, blocks: [{ '@block/table': { rows: 20 } }] }, null, 2)}\n`;

/** A list with static file versions. `width` is the width of the list's column. */
function Example({ size, width }: { size: FileChangeSize; width: string }) {
  const [openPath, setOpenPath] = useState<string | null>(CHANGES[0]!.path);
  return (
    <Box width={width} padding="md" bg="bg">
      <FileChangeList
        changes={CHANGES}
        size={size}
        openPath={openPath}
        onOpen={setOpenPath}
        renderDiff={(change) => (
          <FileDiffView
            path={change.path}
            before={change.kind === 'added' ? null : page('Services')}
            after={change.kind === 'deleted' ? null : page('All services')}
          />
        )}
        renderActions={(change) =>
          change.kind === 'deleted' ? null : <FileEditButton path={change.path} onEdit={() => {}} />
        }
      />
    </Box>
  );
}

const meta = preview.meta({
  title: 'Components/FileChangeList',
  component: FileChangeList,
});

export const Medium = meta.story({
  name: 'Medium, in a page column',
  render: () => <Example size="md" width="2xl" />,
});

export const Small = meta.story({
  name: 'Small, in the agent panel',
  render: () => <Example size="sm" width="sm" />,
});
