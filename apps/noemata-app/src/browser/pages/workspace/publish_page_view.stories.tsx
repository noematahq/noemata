import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box, Flex, Stack } from '@chakra-ui/react';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { fileFramesIn, routeTrieOf } from '@noemata/frames/shared/store/route_hosts.ts';
import type { RequiredVersionBumpDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { outlineRule } from '../../ui/rule.ts';
import { PublishBar } from './publish_bar.tsx';
import { blockedReasonOf } from './publish_blocked_reason.ts';
import { NO_FRAMES, publishFramesOf } from './publish_frames.ts';
import { PublishPageView, type PublishPageViewProps } from './publish_page_view.tsx';
import {
  STORY_CHANGES,
  STORY_CONFLICTS,
  STORY_DRAFT_PATHS,
  STORY_ERRORS,
  STORY_LOCAL,
  STORY_NO_OBJECTS,
  STORY_OBJECTS,
  STORY_OBJECTS_UNRESOLVED,
  STORY_PACKS,
  STORY_VERSIONS,
} from './publish_story_data.ts';
import type { PublishValidation } from './publish_types.ts';
import { ValidationStatus } from './validation_status.tsx';

const meta = preview.meta({
  title: 'Pages/Workspace/PublishPage',
  component: PublishPageView,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <Box height="100dvh">
        <Story />
      </Box>
    ),
  ],
});

const STORY_TRIE = routeTrieOf(STORY_DRAFT_PATHS);

const storyFrames = (path: string) => fileFramesIn(STORY_TRIE, path);

const BASE: PublishPageViewProps = {
  changes: STORY_CHANGES,
  conflicts: [],
  objects: { ready: STORY_OBJECTS },
  local: STORY_LOCAL,
  validations: null,
  phase: { ready: {} },
  openPath: null,
  selected: new Set(),
  resolving: new Map(),
  sections: new Map(),
  onSectionOpenChange: fn(),
  frames: { ready: { framesOf: publishFramesOf(storyFrames, storyFrames) } },
  packs: STORY_PACKS,
  versions: STORY_VERSIONS,
  openRows: new Map(),
  onOpenRowsChange: fn(),
  renderDiff: () => null,
  onOpen: fn(),
  onSelect: fn(),
  onEdit: fn(),
  onDiscard: fn(),
  onResolve: fn(),
};

/** The framed schema and online validations, as the workspace shows them. */
function Validations({ schema }: { schema: PublishValidation }) {
  const status = (title: string, validation: PublishValidation) => (
    <Box {...outlineRule('border')}>
      <ValidationStatus
        title={title}
        validation={validation}
        onCheck={fn()}
        onCancel={null}
        disabledReason={null}
        onReveal={fn()}
        onAttach={fn()}
      />
    </Box>
  );
  return (
    <Stack gap="sm">
      {status('Schema validation', schema)}
      {status('Online validation', { idle: {} })}
    </Stack>
  );
}

/**
 * Shows the page view with the publish bar below it. The open tree rows and
 * the open file start from the props and are kept in state.
 */
function Static({
  bump = null,
  schema = { checked: { issues: [] } },
  ...props
}: Partial<PublishPageViewProps> & {
  bump?: RequiredVersionBumpDTO | null;
  schema?: PublishValidation;
}) {
  const view = { ...BASE, validations: <Validations schema={schema} />, ...props };
  const [openRows, setOpenRows] = useState(view.openRows);
  const [openPath, setOpenPath] = useState(view.openPath);
  return (
    <Flex direction="column" height="100%" minH="0">
      <Box flex="1" minH="0">
        <PublishPageView
          {...view}
          openRows={openRows}
          onOpenRowsChange={setOpenRows}
          openPath={openPath}
          onOpen={setOpenPath}
        />
      </Box>
      {view.changes.length > 0 ? (
        <PublishBar
          count={view.changes.length}
          onPublish={fn()}
          onDiscardAll={fn()}
          blocked={blockedReasonOf(view.conflicts.length, schema, { idle: {} })}
          publishing={'publishing' in view.phase}
          bump={bump}
        />
      ) : null}
    </Flex>
  );
}

export const Ready = meta.story({
  name: 'Ready to publish',
  render: () => <Static />,
});

export const BumpsRequiredVersion = meta.story({
  name: 'A publication that bumps the required Noemata version',
  render: () => (
    <Static
      bump={{
        summary: 'Publishing this change will require noemata 1.4.0',
        detail:
          'Previously, noemata 1.3.0 was required. Make sure that all instances have been updated to 1.4.0 before publishing.',
      }}
    />
  ),
});

export const FileOpen = meta.story({
  name: 'A modified file with its difference shown',
  render: () => (
    <Static
      openPath="@frames/@opentelemetry/index.page.json"
      openRows={new Map(['frame:@opentelemetry#files'].map((key) => [key, true]))}
    />
  ),
});

export const ObjectOpen = meta.story({
  name: 'A modified definition with its difference shown',
  render: () => (
    <Static
      openRows={
        new Map(
          [
            'pack:@frames/@opentelemetry',
            'frame:@opentelemetry/reports',
            'frame:@opentelemetry/reports#workflows',
            'frame:@opentelemetry/reports#files',
            'object:@frames/@opentelemetry/reports.workflows.json#weekly_summary',
          ].map((key) => [key, true]),
        )
      }
    />
  ),
});

export const ConflictOpen = meta.story({
  name: 'A conflict with its difference shown',
  render: () => <Static conflicts={STORY_CONFLICTS} openPath={STORY_CONFLICTS[0]!.path} />,
});

export const Selection = meta.story({
  name: 'Rows selected for a bulk action',
  render: () => (
    <Static
      conflicts={STORY_CONFLICTS}
      selected={
        new Set([
          STORY_CONFLICTS[0]!.path,
          '@frames/team.connectors.json',
          '@frames/pagerduty.secret.json',
        ])
      }
    />
  ),
});

export const Resolving = meta.story({
  name: 'A discard and a resolution running',
  render: () => (
    <Static
      conflicts={STORY_CONFLICTS}
      selected={new Set(['@frames/team.connectors.json'])}
      resolving={
        new Map([
          [STORY_CONFLICTS[0]!.path, 'theirs'],
          ['@frames/team.connectors.json', 'theirs'],
        ])
      }
    />
  ),
});

export const Expanded = meta.story({
  name: 'Frames and groups opened',
  render: () => (
    <Static
      openRows={
        new Map(
          [
            'pack:@frames/@opentelemetry',
            'pack:',
            'frame:@opentelemetry#workflows',
            'frame:@opentelemetry/k8s',
            'pack:#connectors',
            'pack:#files',
          ].map((key) => [key, true]),
        )
      }
    />
  ),
});

export const FramesLoading = meta.story({
  name: 'Frames being checked',
  render: () => <Static frames={{ loading: {} }} />,
});

export const FramesFailed = meta.story({
  name: 'Deleted files that could not be matched to their frames',
  render: () => (
    <Static
      frames={{
        failed: {
          framesOf: publishFramesOf(storyFrames, NO_FRAMES),
          message: 'The published revision could not be listed.',
        },
      }}
      openRows={new Map(['pack:#files'].map((key) => [key, true]))}
    />
  ),
});

export const PlanLoading = meta.story({
  name: 'Plan being read',
  render: () => <Static objects={{ loading: {} }} />,
});

export const Conflicts = meta.story({
  name: 'Conflicts (publish blocked)',
  render: () => <Static conflicts={STORY_CONFLICTS} />,
});

export const ConflictsClosed = meta.story({
  name: 'Conflicts closed, with the warning still shown',
  render: () => <Static conflicts={STORY_CONFLICTS} sections={new Map([['Conflicts', false]])} />,
});

export const SchemaErrors = meta.story({
  name: 'Schema errors (publish blocked)',
  render: () => <Static schema={{ checked: { issues: STORY_ERRORS } }} />,
});

export const UnresolvedDefinitions = meta.story({
  name: 'Definitions that could not be compared',
  render: () => <Static objects={{ ready: STORY_OBJECTS_UNRESOLVED }} />,
});

export const Publishing = meta.story({
  name: 'Publishing',
  render: () => <Static phase={{ publishing: {} }} />,
});

export const Published = meta.story({
  name: 'Published',
  render: () => (
    <Static
      changes={[]}
      objects={{ ready: STORY_NO_OBJECTS }}
      local={STORY_LOCAL}
      phase={{ published: { count: 10 } }}
    />
  ),
});

export const Stale = meta.story({
  name: 'Someone published meanwhile',
  render: () => <Static conflicts={STORY_CONFLICTS.slice(0, 1)} phase={{ stale: {} }} />,
});

export const Failed = meta.story({
  name: 'Refused by the server',
  render: () => (
    <Static
      phase={{
        failed: {
          message:
            'You are missing the ALTER grant on default.otel_traces, which the database changes need.',
        },
      }}
    />
  ),
});

export const Empty = meta.story({
  name: 'Nothing to publish',
  render: () => <Static changes={[]} objects={{ ready: STORY_NO_OBJECTS }} local={[]} />,
});
