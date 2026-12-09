import { Box, HStack, Icon, Spinner, Text, VStack, type SystemStyleObject } from '@chakra-ui/react';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { LuGitBranch } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { DEFAULT_MD_SIZE } from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';
import type { ElementSession } from '@noemata/frames/shared/blocks/nodes/blocks/session/session_element.ts';
import type { ImageContent } from '@noemata/frames/shared/blocks/nodes/blocks/session/session_types.ts';
import { getDateFormatter, getNumberFormatter } from '@noemata/format/format_utils.ts';
import { CodeRenderer } from '../code/code_renderer.tsx';
import { Markdown } from '../md/markdown.tsx';
import { PaginationComponent } from '../pagination/pagination_component.tsx';
import { SURFACE_ACCENT_VAR } from '../tinted_surface.ts';
import { SessionImage } from './session_image.tsx';
import { ItemDisclosure } from './item_disclosure.tsx';
import { ProseSizeProvider, useProseSize } from './prose_size_context.ts';
import { thinkingSummary } from './thinking_summary.ts';
import { ToolStatus } from './tool_status.tsx';
import {
  buildSession,
  flattenSession,
  countLabel,
  groupSessionItems,
  type BranchCursor,
  isCoreSessionItem,
  type SessionItem,
  type SessionItemExtension,
  type SessionTurn,
  type SessionTurnFoot,
  type StepItem,
  type StepItemData,
  type ToolItemData,
  type VisibleTurn,
} from './build_session.ts';

/** Compact token counts (1_620 → "1.6K") via the shared number formatter. */
const formatCompact = getNumberFormatter({ compact: true, decimals: 1 });
/** The turn's clock time; the session's own date heads the transcript. */
const formatTurnClock = getDateFormatter({ absolute: 'HH:mm' });
/** Largest width of a `@block/session` transcript. */
const READING_WIDTH = '740px';
/** Prose size of a `@block/session` transcript, one step below the Markdown default. */
const SESSION_PROSE_SIZE: Size = 'sm';

/**
 * Renders an agent session (Claude, Codex, …) as a vertical transcript: user
 * prompts in right-aligned brand-tinted blocks, assistant responses at full
 * width on the left, and collapsible thinking / tool-call items. Consecutive same-role turns
 * sit closer together, so a run of assistant steps reads as one response. The
 * transcript is centered and at most `READING_WIDTH` wide.
 */
export const SessionComponent: ComponentElement<ElementSession> = ({ blocks }) => {
  const tree = useMemo(() => buildSession(blocks), [blocks]);
  const [selections, setSelections] = useState<Record<string, number>>({});
  const turns = useMemo(() => flattenSession(tree, selections), [tree, selections]);

  const selectVersion = useCallback((key: string, index: number) => {
    setSelections((prev) => ({ ...prev, [key]: index }));
  }, []);

  return (
    <Box maxW={READING_WIDTH} mx="auto" fontSize={SESSION_PROSE_SIZE}>
      <SessionTimeline
        turns={turns}
        onSelectVersion={selectVersion}
        proseSize={SESSION_PROSE_SIZE}
      />
    </Box>
  );
};

/**
 * User prompts sit on `bg.subtle` with a hint of brand pink, and the code
 * inside them on a stronger brand mix into the darker `bg.muted`.
 */
const USER_PROMPT_SURFACE: SystemStyleObject = {
  bg: 'color-mix(in oklab, var(--chakra-colors-brand-solid) 4%, var(--chakra-colors-bg-subtle))',
  [SURFACE_ACCENT_VAR]:
    'color-mix(in oklab, var(--chakra-colors-brand-solid) 8%, var(--chakra-colors-bg-muted))',
};

const noopSelectVersion = () => {};

export interface SessionTimelineProps<Extra extends SessionItemExtension = never> {
  turns: VisibleTurn<Extra>[];
  /** Fork version selector; omit for linear transcripts that never branch. */
  onSelectVersion?: (key: string, index: number) => void;
  /** Show the per-turn timestamp/token foot. Off in the live agent panel. */
  showFoot?: boolean;
  /** Append a trailing "working" row (spinner) while a reply streams. */
  loading?: boolean;
  /** Base size for message prose. One step down in the narrow agent panel. */
  proseSize?: Size;
  /**
   * Renders items whose kinds are in `Extra`. Items in `Extra` are omitted
   * when this callback is absent.
   */
  renderItem?: (item: Extra) => ReactNode;
  /** Kinds in `Extra` that fold into a run of tool calls and thinking. */
  stepKinds?: ReadonlySet<Extra['kind']>;
}

const NO_STEP_KINDS: ReadonlySet<string> = new Set();

/**
 * Presentational transcript: the per-turn rendering, decoupled from how the `VisibleTurn[]` were derived. `@element/
 * session` feeds it the flattened conversation tree; the live agent panel feeds
 * it a linear run of turns (see `toLinearVisibleTurns`).
 */
export function SessionTimeline<Extra extends SessionItemExtension = never>({
  turns,
  onSelectVersion,
  showFoot = true,
  loading = false,
  proseSize = DEFAULT_MD_SIZE,
  renderItem,
  stepKinds = NO_STEP_KINDS,
}: SessionTimelineProps<Extra>) {
  const lastRole = turns.length > 0 ? turns[turns.length - 1].turn.role : undefined;
  return (
    <ProseSizeProvider value={proseSize}>
      <Box>
        {turns.map((visible, i) => (
          // Consecutive same-role turns sit closer together than a change of role.
          <Box
            key={visible.turn.id}
            mt={i === 0 ? undefined : turns[i - 1].turn.role === visible.turn.role ? 'sm' : 'xl'}
          >
            <Turn
              turn={visible.turn}
              branch={visible.branch}
              foot={showFoot ? visible.foot : undefined}
              onSelectVersion={onSelectVersion ?? noopSelectVersion}
              renderItem={renderItem}
              stepKinds={stepKinds}
            />
          </Box>
        ))}
        {loading ? (
          <HStack
            gap="sm"
            color="fg.muted"
            mt={lastRole === undefined ? undefined : lastRole === 'assistant' ? 'sm' : 'xl'}
          >
            <Spinner size="xs" />
            <Text>Working…</Text>
          </HStack>
        ) : null}
      </Box>
    </ProseSizeProvider>
  );
}

interface TurnProps<Extra extends SessionItemExtension> {
  turn: SessionTurn<Extra>;
  branch?: BranchCursor;
  foot?: SessionTurnFoot;
  onSelectVersion: (key: string, index: number) => void;
  renderItem: ((item: Extra) => ReactNode) | undefined;
  stepKinds: ReadonlySet<string>;
}

function Turn<Extra extends SessionItemExtension>({
  turn,
  branch,
  foot,
  onSelectVersion,
  renderItem,
  stepKinds,
}: TurnProps<Extra>) {
  const grouped = useMemo(() => groupSessionItems(turn.items, stepKinds), [turn.items, stepKinds]);
  const user = turn.role === 'user';
  const items = grouped.map((entry, i) =>
    entry.kind === 'step_group' ? (
      <StepGroup key={i} steps={entry.steps} renderItem={renderItem} />
    ) : (
      <Item key={i} item={entry.item} renderItem={renderItem} />
    ),
  );
  return (
    <VStack align={user ? 'end' : 'stretch'} gap="sm">
      {branch ? <VersionSwitcher branch={branch} onSelectVersion={onSelectVersion} /> : null}
      {user ? (
        <VStack align="stretch" gap="sm" maxW="85%" px="lg" py="md" css={USER_PROMPT_SURFACE}>
          {items}
        </VStack>
      ) : (
        items
      )}
      {foot ? <TurnFoot foot={foot} /> : null}
    </VStack>
  );
}

/**
 * Steps between the sibling versions of a forked turn (an edited or retried
 * message). The newest version is `N of N` and the default; reuses the shared
 * pagination control, which disables its buttons at the ends.
 */
function VersionSwitcher({
  branch,
  onSelectVersion,
}: {
  branch: BranchCursor;
  onSelectVersion: (key: string, index: number) => void;
}) {
  const { key, index, count } = branch;
  return (
    <HStack gap="2xs" alignSelf="start" color="fg.subtle">
      <Icon as={LuGitBranch} boxSize="3" />
      <PaginationComponent
        loading={false}
        page={index}
        pageSize={1}
        rowCount={1}
        hasNext={index < count - 1}
        total={count}
        compact
        onPageChange={(next) =>
          onSelectVersion(key, typeof next === 'function' ? (next(index) ?? index) : next)
        }
      />
    </HStack>
  );
}

function Item<Extra extends SessionItemExtension>({
  item,
  renderItem,
}: {
  item: SessionItem<Extra>;
  renderItem: ((item: Extra) => ReactNode) | undefined;
}) {
  if (!isCoreSessionItem(item)) {
    return renderItem?.(item) ?? null;
  }
  switch (item.kind) {
    case 'text':
      return <MessageCard text={item.text} />;
    case 'thinking':
      return <ThinkingItem text={item.text} />;
    case 'note':
      return (
        <Text textStyle="xs" color="fg.muted">
          {item.text}
        </Text>
      );
    case 'image':
      return <ImageItem image={item.image} />;
    case 'tool':
      return <ToolItem item={item} />;
  }
}

function MessageCard({ text }: { text: string }) {
  const proseSize = useProseSize();
  // The prose zeroes its own first/last block margins, so the first line sits
  // flush with the top of its turn or prompt block. Inner paragraph margins are
  // kept, so multi-paragraph messages still breathe.
  return <Markdown text={text} size={proseSize} />;
}

function ImageItem({ image }: { image: ImageContent }) {
  return <SessionImage src={`data:${image.mediaType};base64,${image.data}`} name="" />;
}

function ThinkingItem({ text }: { text: string }) {
  const summary = thinkingSummary(text);
  const proseSize = useProseSize();
  return (
    <ItemDisclosure
      // The summary previews the thought, so `aria-label` names the row.
      ariaLabel="Thinking"
      label={
        <Text truncate flex="1" minW="0" fontSize={proseSize} color="fg.muted" fontStyle="italic">
          {summary}
        </Text>
      }
    >
      <Box pl="md" borderLeftWidth="1px" borderColor="border" color="fg.muted" fontStyle="italic">
        <Markdown text={text} size={proseSize} />
      </Box>
    </ItemDisclosure>
  );
}

/**
 * A run of consecutive steps behind one row, so a long chain of work reads as a
 * single step rather than filling the transcript. Expanding it reveals the
 * individual steps, each still expandable in turn.
 */
function StepGroup<Extra extends SessionItemExtension>({
  steps,
  renderItem,
}: {
  steps: StepItem<Extra>[];
  renderItem: ((item: Extra) => ReactNode) | undefined;
}) {
  const core = steps.filter((step): step is StepItemData => isCoreSessionItem(step));
  const tools = core.filter((step): step is ToolItemData => step.kind === 'tool');
  const failed = tools.filter((tool) => tool.result?.isError === true).length;
  const count = countLabel(tools.length, core.length - tools.length);
  const proseSize = useProseSize();
  return (
    <ItemDisclosure
      label={
        <Text fontSize={proseSize} color="fg.muted" flex="1" minW="0" truncate>
          {count}
        </Text>
      }
      right={
        failed > 0 ? (
          <Text flexShrink="0" textStyle="caption" color="fg.error" fontWeight="medium">
            {failed} failed
          </Text>
        ) : (
          <ToolStatus error={false} durationMs={totalDurationMs(tools)} />
        )
      }
    >
      <VStack align="stretch" gap="xs">
        {steps.map((step, i) => (
          <Item key={i} item={step} renderItem={renderItem} />
        ))}
      </VStack>
    </ItemDisclosure>
  );
}

/**
 * The run's wall-clock cost, or `undefined` when no call was timed — summing a
 * partially-timed run would under-report it as though the untimed calls were
 * free. Thinking carries no duration, so only the tool calls are summed.
 */
function totalDurationMs(tools: ToolItemData[]): number | undefined {
  if (tools.length === 0 || tools.some((tool) => tool.durationMs == null)) {
    return undefined;
  }
  return tools.reduce((total, tool) => total + (tool.durationMs ?? 0), 0);
}

function ToolItem({ item }: { item: ToolItemData }) {
  const error = item.result?.isError ?? false;
  const proseSize = useProseSize();
  return (
    <ItemDisclosure
      label={
        <Text fontSize={proseSize} color="fg.muted" flex="1" minW="0" truncate>
          {toolLabel(item)}
        </Text>
      }
      right={<ToolStatus error={error} durationMs={item.durationMs} />}
    >
      <VStack align="stretch" gap="sm">
        {hasInput(item.input) ? (
          <IoBlock label="input">
            <CodeRenderer code={prettyInput(item.input)} language="json" />
          </IoBlock>
        ) : null}
        {item.result ? (
          <IoBlock label={error ? 'error' : 'output'}>
            <CodeRenderer code={item.result.text} language="plaintext" />
          </IoBlock>
        ) : null}
      </VStack>
    </ItemDisclosure>
  );
}

function IoBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box>
      <Text
        textStyle="caption"
        textTransform="uppercase"
        letterSpacing="wider"
        color="fg.subtle"
        mb="xs"
      >
        {label}
      </Text>
      {children}
    </Box>
  );
}

function TurnFoot({ foot }: { foot: SessionTurnFoot }) {
  const tokens = foot.tokens && formatTokens(foot.tokens);
  return (
    <HStack gap="xs" px="2xs" color="fg.subtle" textStyle="caption">
      <Text>{formatTurnClock(foot.timestamp.getTime())}</Text>
      {tokens ? (
        <>
          <Text color="fg.muted" aria-hidden>
            ·
          </Text>
          <Text>{tokens}</Text>
        </>
      ) : null}
    </HStack>
  );
}

/** The call's `description` input, which Bash calls carry, or else the tool name. */
function toolLabel(item: ToolItemData): string {
  const input: unknown = item.input;
  if (typeof input === 'object' && input !== null && 'description' in input) {
    const { description } = input;
    if (typeof description === 'string' && description !== '') {
      return description;
    }
  }
  return item.name;
}

function hasInput(input: unknown): boolean {
  if (input == null) {
    return false;
  }
  if (typeof input === 'object') {
    return Object.keys(input).length > 0;
  }
  return String(input).length > 0;
}

function prettyInput(input: unknown): string {
  if (typeof input === 'string') {
    return input;
  }
  return JSON.stringify(input, null, 2);
}

function formatTokens(tokens: NonNullable<SessionTurnFoot['tokens']>): string | null {
  const parts: string[] = [];
  if (tokens.input != null) {
    parts.push(`${formatCompact(tokens.input)} in`);
  }
  if (tokens.output != null) {
    parts.push(`${formatCompact(tokens.output)} out`);
  }
  if (tokens.cacheRead != null) {
    parts.push(`${formatCompact(tokens.cacheRead)} cache`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}
