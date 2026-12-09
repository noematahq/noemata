import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import { SessionPicker } from './session_picker.tsx';

const SESSIONS: SessionSummary[] = [
  {
    id: 's1',
    title: 'Build the agent side panel',
    provider: 'claude_code',
    last_modified: Date.parse('2026-06-19T09:14:00Z'),
  },
  {
    id: 's2',
    title: 'Refactor the session timeline renderer',
    provider: 'claude_code',
    last_modified: Date.parse('2026-06-18T16:40:00Z'),
  },
  {
    id: 's3',
    title: 'ClickHouse skip-index pruning in frame SQL',
    provider: 'claude_code',
    last_modified: Date.parse('2026-06-17T11:05:00Z'),
  },
  {
    id: 's4',
    title: 'Evaluate GitHub receiver for telemetry correlation',
    provider: 'claude_code',
    last_modified: Date.parse('2026-06-16T08:30:00Z'),
  },
];

/** Right-aligned trigger for the session popover. */
function Frame({ children }: { children: ReactNode }) {
  return (
    <Box height="360px" width="420px" padding="md" display="flex" justifyContent="flex-end">
      {children}
    </Box>
  );
}

const meta = preview.meta({
  title: 'Agent/SessionPicker',
  component: SessionPicker,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <Frame>
        <Story />
      </Frame>
    ),
  ],
});

export const Open = meta.story({
  render: () => (
    <SessionPicker
      defaultOpen
      sessions={SESSIONS}
      statuses={{}}
      loading={false}
      onOpen={() => {}}
    />
  ),
});

export const WithStatuses = meta.story({
  render: () => (
    <SessionPicker
      defaultOpen
      sessions={SESSIONS}
      statuses={{ s1: 'running', s4: 'interrupted' }}
      loading={false}
      onOpen={() => {}}
    />
  ),
});

export const Loading = meta.story({
  render: () => <SessionPicker defaultOpen sessions={[]} statuses={{}} loading onOpen={() => {}} />,
});

export const Empty = meta.story({
  render: () => (
    <SessionPicker defaultOpen sessions={[]} statuses={{}} loading={false} onOpen={() => {}} />
  ),
});

export const Errored = meta.story({
  name: 'Error',
  render: () => (
    <SessionPicker
      defaultOpen
      sessions={[]}
      statuses={{}}
      loading={false}
      error="Failed to list sessions (404)"
      onOpen={() => {}}
    />
  ),
});
