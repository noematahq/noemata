import { Box } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { PublishIssue } from '../../pages/workspace/publish_types.ts';
import { WorkspaceTree } from '../../pages/workspace/workspace_tree.tsx';
import { workspaceTreeOf } from '../../pages/workspace/workspace_tree_nodes.ts';
import { EditableFileHandle } from './editable_file_handle.ts';
import type { FileConflict } from './editor_store.ts';
import type { FileAccess } from './file_access.ts';
import { EditorPanelView } from './editor_panel_view.tsx';

const meta = preview.meta({
  title: 'Editor/Panel',
  component: EditorPanelView,
  parameters: { layout: 'fullscreen' },
});

const FRAME_JSON = `{
  "title": "Services",
  "view": {
    "tables": { "spans": {} }
  },
  "page": { "@block/fragment": null }
}
`;

const WRITABLE: FileAccess = { type: 'writable' };

const WORKSPACE_PATHS = [
  '@frames/services/index.frame.json',
  '@frames/services/detail.page.json',
  '@frames/hosts/index.frame.json',
  'notes.md',
];

function buildHandles(
  paths: string[],
  dirty: string[],
  access: FileAccess,
): Map<string, EditableFileHandle> {
  const map = new Map<string, EditableFileHandle>();
  for (const path of paths) {
    const handle = new EditableFileHandle(path, FRAME_JSON, access);
    if (dirty.includes(path)) {
      handle.doc.getText('root').insert(0, '  ');
    }
    map.set(path, handle);
  }
  return map;
}

function PanelStory({
  paths,
  dirty = [],
  conflicts = new Map(),
  findings = [],
  access = WRITABLE,
  browserOpen: initialBrowserOpen = false,
  width = '100%',
}: {
  paths: string[];
  dirty?: string[];
  conflicts?: ReadonlyMap<string, FileConflict>;
  findings?: readonly PublishIssue[];
  access?: FileAccess;
  browserOpen?: boolean;
  /** The panel width, as a CSS length. */
  width?: string;
}) {
  const handles = useMemo(() => buildHandles(paths, dirty, access), [paths, dirty, access]);
  const [openPaths, setOpenPaths] = useState(paths);
  const [activePath, setActivePath] = useState<string | null>(paths[0] ?? null);
  const [browserOpen, setBrowserOpen] = useState(initialBrowserOpen);
  const [browserShare, setBrowserShare] = useState(1 / 3);
  const [expanded, setExpanded] = useState<readonly string[]>(['@frames', '@frames/services']);
  const root = useMemo(() => workspaceTreeOf(WORKSPACE_PATHS, null, new Map()), []);

  return (
    <Box height="100vh" width={width} bg="bg" borderRightWidth="1px" borderColor="border">
      <EditorPanelView
        openPaths={openPaths}
        activePath={activePath}
        handles={handles}
        conflicts={conflicts}
        onSelect={setActivePath}
        onClose={(path) => setOpenPaths((current) => current.filter((p) => p !== path))}
        onSave={() => {}}
        onAcceptRemote={() => {}}
        onKeepLocal={() => {}}
        focusGeneration={0}
        onClosePanel={() => {}}
        active
        findings={findings}
        onRevealFinding={() => {}}
        onAttachFindings={() => {}}
        browserOpen={browserOpen}
        onBrowserOpenChange={setBrowserOpen}
        browserShare={browserShare}
        onBrowserShareChange={setBrowserShare}
        overlayExists
        onRevealFolder={() => setBrowserOpen(true)}
        onOpenFile={setActivePath}
        browser={
          <Box padding="sm">
            <WorkspaceTree
              root={root}
              marks={new Map()}
              selected={activePath}
              expanded={expanded}
              onExpandedChange={setExpanded}
              onOpen={setActivePath}
            />
          </Box>
        }
      />
    </Box>
  );
}

export const Empty = meta.story({
  render: () => <PanelStory paths={[]} />,
});

export const ManagedFile = meta.story({
  render: () => (
    <PanelStory
      paths={['@frames/@opentelemetry/services/index.frame.json']}
      access={{
        type: 'managed',
        integrationId: '@opentelemetry',
        overlayPath: '@frames/@opentelemetry/services/index.frame.overrides.json',
      }}
    />
  ),
});

export const ReadOnlyWorkspace = meta.story({
  render: () => (
    <PanelStory
      paths={['@frames/services/index.frame.json']}
      access={{ type: 'no_writable_layer' }}
    />
  ),
});

export const BrowserBesideEditor = meta.story({
  name: 'Browser beside the editor',
  render: () => <PanelStory paths={['@frames/services/index.frame.json']} browserOpen />,
});

export const BrowserInPlaceOfEditor = meta.story({
  name: 'Browser in place of the editor',
  render: () => (
    <PanelStory paths={['@frames/services/index.frame.json']} browserOpen width="480px" />
  ),
});

export const SingleFile = meta.story({
  render: () => <PanelStory paths={['@frames/services/index.frame.json']} />,
});

export const MultipleTabsWithConflict = meta.story({
  render: () => (
    <PanelStory
      paths={[
        '@frames/services/index.frame.json',
        '@frames/hosts/index.frame.json',
        '@frames/services/detail.page.json',
      ]}
      dirty={['@frames/hosts/index.frame.json']}
      conflicts={
        new Map<string, FileConflict>([
          ['@frames/services/index.frame.json', { type: 'modified', theirContents: FRAME_JSON }],
        ])
      }
    />
  ),
});

export const WithFindings = meta.story({
  render: () => (
    <PanelStory
      paths={['@frames/services/index.frame.json']}
      findings={[
        {
          target: 'services',
          path: '@frames/services/index.frame.json',
          severity: 'error',
          message: 'Unknown template "tabs/overvew"',
          pointer: '/page/@block/fragment',
          state: null,
        },
        {
          target: 'services',
          path: '@frames/services/index.frame.json',
          severity: 'warning',
          message: 'Column "ErrShare" has no format; values show as raw ratios',
          pointer: '/view/tables/spans',
          state: 'default',
        },
      ]}
    />
  ),
});
