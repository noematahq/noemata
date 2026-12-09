import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { useState, type ReactNode } from 'react';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import { FileDiffView } from '../file_diff/file_diff_view.tsx';
import { buildModelOptions, DEFAULT_EFFORT, type AgentEffortLevel } from './agent_models.ts';
import { AgentPanelView, type AgentPanelViewProps } from './agent_panel_view.tsx';
import type { AgentSessionTurn, FileDiffRenderer } from './agent_session_items.ts';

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
];

const EFFORT_LEVELS: AgentEffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const MODELS = buildModelOptions({
  models: [
    { name: 'opus', label: 'Opus 5.5', effort_levels: EFFORT_LEVELS },
    { name: 'fable', label: 'Fable 5.1', effort_levels: EFFORT_LEVELS },
    { name: 'sonnet', label: 'Sonnet 5.5', effort_levels: EFFORT_LEVELS },
    { name: 'haiku', label: 'Haiku 4.5' },
  ],
  default_model: { label: 'Opus 5.5', effort_levels: EFFORT_LEVELS },
});

/** Stores the model and effort selection for the story controls. */
function useControls() {
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState(DEFAULT_EFFORT);
  return { model, onModelChange: setModel, effort, onEffortChange: setEffort };
}

/** Renders the panel with interactive model and effort selectors. */
function Panel(props: Omit<AgentPanelViewProps, keyof ReturnType<typeof useControls>>) {
  return <AgentPanelView {...props} {...useControls()} />;
}

const FRAME = (title: string) =>
  `${JSON.stringify({ title, view: { table: 'otel_traces' } }, null, 2)}\n`;

/** Shows an added file's text and a modified file's changed title. */
const renderFileDiff: FileDiffRenderer = (_turn, file) => (
  <FileDiffView
    path={file.path}
    before={file.kind === 'added' ? null : FRAME('API endpoints')}
    after={FRAME(file.kind === 'added' ? 'Service endpoints' : 'Endpoints')}
  />
);

/** Shared model selector and session picker props for the stories. */
const controlProps = {
  providers: ['claude_code', 'codex'] as const,
  provider: 'claude_code' as const,
  onProviderChange: () => {},
  models: MODELS,
  sessions: SESSIONS,
  sessionStatuses: { s2: 'running' as const },
  capabilities: [] as const,
  sessionsLoading: false,
  onOpenSessions: () => {},
  onSelectSession: () => {},
  attachments: [],
  queued: [],
  usage: undefined,
  onSendNow: () => {},
  onRemoveQueued: () => {},
  onRemoveAttachment: () => {},
  onAddImageFiles: () => {},
  onClose: () => {},
  renderFileDiff,
  onEditFile: () => {},
};

/** Frame sized to the side panel. */
function PanelFrame({ children }: { children: ReactNode }) {
  return (
    <Box height="600px" width="420px" borderWidth="1px" borderColor="border" bg="bg">
      {children}
    </Box>
  );
}

/** A 2 × 2 PNG with two gray and two blue pixels. */
const PNG_DATA =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4//8/AwPD////GRgYGAAtvAX/kCL1LQAAAABJRU5ErkJggg==';

const at = (h: number, m: number) => new Date(2026, 5, 17, h, m);

/** A 320 by 200 pixel bar chart, base64-encoded. */
const SCREENSHOT_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAAC2UlEQVR42u3TQQ0AIAwEwerDEiYRU/6oaEhhkjFw0I3MDTQVngAEDAgYEDAIGBAwIGBAwCBgQMCAgEHAgIABAQMCBgEDAgYEDAgYBAwIGBAwCBgQMCBgQMAgYEDAgIABAYOAAQEDAgYBAwIGBAwIGAQMCBgQMAjYK4CAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgYEDAIGBAwICAAQGDgAEBAwIGAQMCBgQMCBgEDAgYEDAgYBAwIGBAwCBgQMCAgAEBg4ABAUOFMdcVAgYBCxgBCxgELGAQsIBBwAJGwAIGAQsYBCxgELBfR8ACBgELGAQsYAQsYBCwgEHAAgYBCxgBCxgELGAQsIBBwCBgAYOABQwCFjACFjAIWMAgYAGDgAWMgAUMAhYwCFjAIGAQsIBBwALGQdsrYAELWMAIWMACxkHbK2ActL0CFrCABYyABSxgHLS9AkbAAkbAAhYwArZXwDhoewUsYAELGAELWMA4aHsFjIMWMAIWsIARsIAFjIO2V8AIWMAIWMACRsD2ChgHba+ABSxgASNgAQsYB22vgHHQAkbAAhYwAhawgHHQ9gpYwAIWMAIWsIBx0PYKGAdt768BO2h7BSxgB22vgH2wvfYK2AfbK2ABO2h7BSxgB22vgH2wvfYK2AfbK2ABO2h7BSxge+0VsA+2114BO2h7BSxgB22vgH2wvfYK2AfbK2ABO2h7BSxgB22vgH2wvfYK2EHbK2ABO2h7BSxge+0VsA+2114BO2h7BSxgB22vgH2wvfYK2AfbK2ABO2h7BSxgB22vgH2wvfYK2EHbK2ABO2h7BSxge+0VsA+2V8ACdtD2dg3YB9trr4B9sL32CtgH22uvgH2wvQL2wfbaK2AfbK+9AvbB9torYAdtr4B9sL32CtgH22uvgH2wvQL2wfbaK2AfbK+9AvbB9torYB9sr4B9sL32CtgH22uvgH2wvfYK2F5739h7ALqe6p41bbu7AAAAAElFTkSuQmCC';

const CONVERSATION: AgentSessionTurn[] = [
  {
    id: 'u1',
    role: 'user',
    timestamp: at(9, 14),
    items: [
      { kind: 'text', text: 'List the frames in this workspace and summarise what they cover.' },
    ],
  },
  {
    id: 'a1',
    role: 'assistant',
    timestamp: at(9, 14),
    items: [
      { kind: 'text', text: 'Let me look at the frame definitions.' },
      {
        kind: 'tool',
        name: 'Glob',
        summary: '{"pattern":"@frames/**/*.frame.json"}',
        input: { pattern: '@frames/**/*.frame.json' },
        durationMs: 42,
        result: {
          isError: false,
          text: '@frames/services/index.frame.json\n@frames/hosts/index.frame.json',
        },
      },
      {
        kind: 'text',
        text: 'There are **12 frames**. They cover services, hosts, API endpoints, and agent sessions. The agent session frame uses `@block/session`.',
      },
    ],
  },
  {
    id: 'u2',
    role: 'user',
    timestamp: at(9, 16),
    items: [{ kind: 'text', text: 'Which frame would I open to investigate a slow endpoint?' }],
  },
  {
    id: 'a2',
    role: 'assistant',
    timestamp: at(9, 16),
    items: [
      {
        kind: 'tool',
        name: 'Read',
        summary: '{"path":"@frames/api-endpoints/index.frame.json"}',
        input: { path: '@frames/api-endpoints/index.frame.json' },
        durationMs: 18,
        result: { isError: false, text: 'view: { tables: {...} }, page: { blocks: [...] }' },
      },
      {
        kind: 'text',
        text: '**API endpoints** groups data by route. It shows p50, p95, and p99 latency, request rate, and error ratio for each route. Sort by p99 to find slow endpoints.',
      },
    ],
  },
  {
    id: 'u3',
    role: 'user',
    timestamp: at(9, 18),
    items: [{ kind: 'text', text: 'Can you add a frame grouping endpoints by service?' }],
  },
  {
    id: 'a3',
    role: 'assistant',
    timestamp: at(9, 18),
    items: [
      {
        kind: 'text',
        text: 'Yes. I can derive it from the same view by adding a `service` partition above the route one, then a page with a latency heatmap per service.',
      },
      {
        kind: 'tool',
        name: 'Write',
        summary: '{"path":"@frames/service-endpoints/index.frame.json"}',
        input: { path: '@frames/service-endpoints/index.frame.json' },
        durationMs: 64,
        result: { isError: false, text: 'wrote 1 file' },
      },
      {
        kind: 'tool',
        name: 'Bash',
        summary:
          '{"command":"noemata validate @frames/service-endpoints","description":"Validate the new frame"}',
        input: {
          command: 'noemata validate @frames/service-endpoints',
          description: 'Validate the new frame',
        },
        durationMs: 2140,
        result: { isError: false, text: 'validated 1 frame' },
      },
      {
        kind: 'command',
        id: 'validate',
        argv: ['validate', '@frames/service-endpoints'],
        exitCode: 0,
        durationMs: 2080,
      },
      {
        kind: 'tool',
        name: 'Bash',
        summary:
          '{"command":"noemata screenshot service-endpoints","description":"Screenshot the new frame"}',
        input: {
          command: 'noemata screenshot service-endpoints',
          description: 'Screenshot the new frame',
        },
        durationMs: 6310,
        result: { isError: false, text: 'Screenshot written' },
      },
      {
        kind: 'command',
        id: 'screenshot',
        argv: ['screenshot', 'service-endpoints'],
        exitCode: 0,
        durationMs: 6240,
        image: {
          name: 'service-endpoints-20260725T141233.png',
          src: `data:image/png;base64,${SCREENSHOT_PNG}`,
        },
      },
      {
        kind: 'text',
        text: 'Done. **Service endpoints** is saved as a workspace draft. Review it and commit when ready.',
      },
      {
        kind: 'file_changes',
        turn: 2,
        files: [
          { path: '@frames/service-endpoints/index.frame.json', kind: 'added' },
          { path: '@frames/api-endpoints/index.frame.json', kind: 'modified' },
        ],
      },
    ],
  },
];

const meta = preview.meta({
  title: 'Agent/AgentPanel',
  component: AgentPanelView,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <PanelFrame>
        <Story />
      </PanelFrame>
    ),
  ],
});

export const Empty = meta.story({
  render: () => (
    <Panel
      turns={[]}
      status="idle"
      {...controlProps}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

export const WithAttachments = meta.story({
  name: 'Attachments',
  render: () => (
    <Panel
      turns={[]}
      status="idle"
      {...controlProps}
      attachments={[
        { id: 'image', image: { name: 'chart.png', media_type: 'image/png', data: PNG_DATA } },
        ...['Cost by model', 'Tokens by type', '@block/table'].map((title, index) => ({
          id: title,
          screenshot:
            index === 0
              ? { name: `${title}.png`, media_type: 'image/png' as const, data: PNG_DATA }
              : null,
          block: {
            title,
            file: { workspace_path: '@frames/@claude_code/index.page.json', absolute_path: null },
            line: 12,
            frame_id: '@claude_code',
            block: {},
            warnings: [],
          },
        })),
      ]}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

export const Conversation = meta.story({
  render: () => (
    <Panel
      turns={CONVERSATION}
      status="idle"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

/** Shows the Desktop control that hands the conversation to Claude Desktop. */
export const OpenInDesktop = meta.story({
  name: 'Open in Desktop',
  render: () => (
    <Panel
      turns={CONVERSATION}
      status="idle"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      capabilities={['open_in_desktop']}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

/** A turn streams while two prompts wait in the queue; the ring shows the context size. */
export const Queued = meta.story({
  render: () => (
    <Panel
      turns={CONVERSATION}
      status="streaming"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      queued={[
        { messageId: 'q1', text: 'Also add a p99 latency column to the endpoints table.' },
        { messageId: 'q2', text: 'And link each row to its service page.' },
      ]}
      usage={{ contextTokens: 243_400, contextWindow: 1_000_000 }}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

/** Only Claude Code is installed, so the toolbar has no agent selector. */
export const SingleAgent = meta.story({
  render: () => (
    <Panel
      turns={[]}
      status="idle"
      {...controlProps}
      providers={['claude_code']}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

/** The provider has reported the context size but not the window, so the count shows as text. */
export const ContextWithoutWindow = meta.story({
  name: 'Context without window',
  render: () => (
    <Panel
      turns={CONVERSATION}
      status="idle"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      usage={{ contextTokens: 243_400, contextWindow: undefined }}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

/** A narrow panel moves the controls that do not fit into the overflow menu; the send button stays. */
export const Narrow = meta.story({
  decorators: [
    (Story) => (
      <Box height="600px" width="260px" borderWidth="1px" borderColor="border" bg="bg">
        <Story />
      </Box>
    ),
  ],
  render: () => (
    <Panel
      turns={CONVERSATION}
      status="idle"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      capabilities={['open_in_desktop']}
      usage={{ contextTokens: 912_000, contextWindow: 1_000_000 }}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

/** The conversation is open in Claude Desktop or a terminal, so the composer is disabled. */
export const HeldElsewhere = meta.story({
  name: 'Held elsewhere',
  render: () => (
    <Panel
      turns={CONVERSATION}
      status="idle"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      capabilities={['open_in_desktop']}
      sessionStatuses={{ s1: 'external' }}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

export const Streaming = meta.story({
  render: () => (
    <Panel
      turns={CONVERSATION.slice(0, 1)}
      status="streaming"
      sessionId="s1"
      title="List the frames in this workspace"
      {...controlProps}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

export const LoginRequired = meta.story({
  name: 'Login required',
  render: () => (
    <Panel
      turns={[
        {
          id: 'u1',
          role: 'user',
          timestamp: at(9, 14),
          items: [{ kind: 'text', text: 'Do the thing.' }],
        },
      ]}
      status="idle"
      login={{
        login: {
          message: 'Failed to authenticate: OAuth session expired and could not be refreshed',
        },
        checking: false,
        onCheck: undefined,
      }}
      {...controlProps}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});

export const WithError = meta.story({
  name: 'Error',
  render: () => (
    <Panel
      turns={[
        {
          id: 'u1',
          role: 'user',
          timestamp: at(9, 14),
          items: [{ kind: 'text', text: 'Do the thing.' }],
        },
      ]}
      status="idle"
      error="Agent request failed (501)"
      {...controlProps}
      onSend={() => true}
      onStop={() => {}}
      onReset={() => {}}
      onDelete={() => {}}
    />
  ),
});
