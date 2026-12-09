import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { useState } from 'react';
import { fn } from 'storybook/test';
import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import {
  STORY_CHANGES,
  STORY_CONFLICTS,
  STORY_ERRORS,
  STORY_LOCAL,
  STORY_PACKS,
} from './publish_story_data.ts';
import { WorkspaceTree } from './workspace_tree.tsx';
import { highlightedFolders, workspaceMarksOf, workspaceTreeOf } from './workspace_tree_nodes.ts';

const meta = preview.meta({
  title: 'Pages/Workspace/WorkspaceTree',
  component: WorkspaceTree,
  decorators: [
    (Story) => (
      <Box maxW="3xl" padding="xl">
        <Story />
      </Box>
    ),
  ],
});

const PATHS = [
  '@frames/@opentelemetry/index.page.json',
  '@frames/@opentelemetry/README.md',
  '@frames/@opentelemetry/k8s/pods.frame.json',
  '@frames/@opentelemetry/k8s/pods.page.json',
  '@frames/@opentelemetry/k8s/nodes.frame.json',
  '@frames/@opentelemetry/tabs/overview.templates.json',
  '@frames/@opentelemetry/tabs/services.templates.json',
  '@frames/@opentelemetry/storage.templates.json',
  '@frames/@opentelemetry/reports.workflows.json',
  '@frames/@opentelemetry/detectors.workflows.json',
  '@frames/@opentelemetry/views/traces/demo-accelerators.resources.json',
  '@frames/@clickhouse/index.page.json',
  '@frames/@clickhouse/queries.frame.json',
  '@frames/otel-demo/checkout.page.json',
  '@frames/@noemata/docs/index.md',
  'notes/todo.md',
  ...STORY_LOCAL,
];

const STATUS: DraftStatusResponse = {
  revision: { id: 'r1', generation: 1 },
  changes: STORY_CHANGES.map((change) => ({ ...change, draft: 'h1', revision: 'h0' })),
  conflicts: STORY_CONFLICTS.map((conflict) => ({ ...conflict, draft: 'h1', revision: 'h2' })),
  local: [...STORY_LOCAL],
  behind: [],
  required_version_bump: null,
};

function Tree({ status }: { status: DraftStatusResponse }) {
  const root = workspaceTreeOf(PATHS, status, STORY_PACKS);
  const marks = workspaceMarksOf(status, STORY_ERRORS);
  const [expanded, setExpanded] = useState<readonly string[]>(() =>
    highlightedFolders(root, marks),
  );
  return (
    <WorkspaceTree
      root={root}
      marks={marks}
      expanded={expanded}
      onExpandedChange={setExpanded}
      selected={null}
      onOpen={fn()}
    />
  );
}

export const WithChanges = meta.story({
  name: 'Changes, conflicts, and findings',
  render: () => <Tree status={STATUS} />,
});

export const Clean = meta.story({
  name: 'Nothing changed',
  render: () => <Tree status={{ ...STATUS, changes: [], conflicts: [] }} />,
});
