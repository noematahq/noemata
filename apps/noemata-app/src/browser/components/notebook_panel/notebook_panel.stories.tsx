import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { StaticProse } from '../elements/md/pm/static_prose.tsx';
import { proseStyles } from '../elements/md/prose_styles.ts';
import { NotebookPanelView } from './notebook_panel_view.tsx';
import type { NotebookSummary } from './use_notebook_list.ts';

/** Stand-in for the engine-backed editor (unavailable in Storybook). */
function ProseBody({ text }: { text: string }) {
  return (
    <Box css={proseStyles}>
      <StaticProse text={text} cells anchors={false} />
    </Box>
  );
}

const NOTEBOOKS: NotebookSummary[] = [
  {
    path: '.local/notebooks/thirsty-hoover-7a12e0/index.md',
    label: 'Incident timeline',
    updated: new Date('2026-06-22T09:20:00Z'),
  },
  {
    path: '.local/notebooks/clever-otter-3f9b21/index.md',
    label: 'Query scratch',
    updated: new Date('2026-06-21T16:40:00Z'),
  },
  {
    path: '.local/notebooks/sunny-maple-c41d08/index.md',
    label: 'sunny-maple-c41d08',
    updated: new Date('2026-06-19T11:05:00Z'),
  },
];

const controlProps = {
  notebooks: NOTEBOOKS,
  listLoading: false,
  onOpenList: () => {},
  onSelect: () => {},
  onNew: () => {},
  onDeleteAll: () => {},
  onClose: () => {},
};

/** Side-panel-sized frame so the header/editor layout is visible. */
function PanelFrame({ children }: { children: ReactNode }) {
  return (
    <Box height="600px" width="420px" borderWidth="1px" borderColor="border" bg="bg">
      {children}
    </Box>
  );
}

const meta = preview.meta({
  title: 'Notebook/NotebookPanel',
  component: NotebookPanelView,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <PanelFrame>
        <Story />
      </PanelFrame>
    ),
  ],
});

export const Draft = meta.story({
  render: () => (
    <NotebookPanelView title="" onTitleChange={() => {}} {...controlProps}>
      <ProseBody text="" />
    </NotebookPanelView>
  ),
});

export const Authored = meta.story({
  render: () => (
    <NotebookPanelView title="Incident timeline" onTitleChange={() => {}} {...controlProps}>
      <ProseBody text={'# Incident timeline\n\n- 09:14 alert fired\n- 09:20 rollback started\n'} />
    </NotebookPanelView>
  ),
});

export const EmptyList = meta.story({
  render: () => (
    <NotebookPanelView title="" onTitleChange={() => {}} {...controlProps} notebooks={[]}>
      <ProseBody text="" />
    </NotebookPanelView>
  ),
});
