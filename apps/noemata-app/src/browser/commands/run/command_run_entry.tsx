import { Box, Grid, Icon, Progress, Spinner, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import {
  LuCheck,
  LuCircle,
  LuCircleSlash,
  LuCircleX,
  LuDiamond,
  LuFlag,
  LuInfo,
  LuTriangleAlert,
  LuX,
} from 'react-icons/lu';
import type { CommandLogLevel } from '@noemata/commands/command_io.ts';
import { outlineRule } from '../../ui/rule.ts';
import { CommandPromptForm } from './command_prompt_form.tsx';
import {
  promptMessage,
  type CommandPromptAnswer,
  type CommandRunEntry,
  type CommandRunProgressState,
} from './command_run_transcript.ts';

/**
 * Whether an answered prompt is locked, can open its form, or has its form
 * open. The answer locks once the command starts committing.
 */
export type CommandPromptChange =
  | { locked: Record<string, never> }
  | { idle: { start(): void } }
  | {
      editing: {
        draft: CommandPromptAnswer | null;
        /** Restarts the run with `answer` and returns a validation message if refused. */
        save(answer: CommandPromptAnswer): string | null;
        stop(): void;
      };
    };

export interface CommandRunEntryViewProps {
  entry: CommandRunEntry;
  /** Whether the rail continues below this entry. */
  last: boolean;
  /** Whether the run is active; unfinished progress appears stopped after it ends. */
  running: boolean;
  /** Answers the pending prompt and returns a validation message if refused. */
  onAnswer(id: number, answer: CommandPromptAnswer): string | null;
  onCancel(): void;
  /** How the entry's answered prompt can change; ignored for other entries. */
  change: CommandPromptChange;
  /**
   * Whether the entry follows a prompt whose form is open. Saving that form
   * restarts the run from it, so the entry fades and a pending prompt shows
   * only its question.
   */
  inactive: boolean;
}

/** Displays one transcript entry on the rail. Answered prompts show their question and answer. */
export function CommandRunEntryView({
  entry,
  last,
  running,
  onAnswer,
  onCancel,
  change,
  inactive,
}: CommandRunEntryViewProps) {
  const view = (
    <EntryContent
      entry={entry}
      last={last}
      running={running}
      onAnswer={onAnswer}
      onCancel={onCancel}
      change={change}
      inactive={inactive}
    />
  );
  return inactive ? (
    <Box opacity={0.5} aria-disabled>
      {view}
    </Box>
  ) : (
    view
  );
}

function EntryContent({
  entry,
  last,
  running,
  onAnswer,
  onCancel,
  change,
  inactive,
}: CommandRunEntryViewProps) {
  const { content } = entry;
  if ('intro' in content) {
    return (
      <Rail glyph={<Glyph color="fg" icon={<LuCircle />} />} last={last}>
        <Text fontWeight="semibold">{content.intro.title}</Text>
      </Rail>
    );
  }
  if ('outro' in content) {
    return (
      <Rail glyph={<Glyph color="fg.success" icon={<LuFlag />} />} last={last}>
        <Text fontWeight="semibold">{content.outro.message}</Text>
      </Rail>
    );
  }
  if ('note' in content) {
    return (
      <Rail glyph={<Glyph color="fg.muted" icon={<LuInfo />} />} last={last}>
        <Stack gap="xs" padding="md" borderRadius="md" bg="bg.subtle" {...outlineRule('border')}>
          <Text textStyle="label">{content.note.title}</Text>
          <Text whiteSpace="pre-wrap" color="fg.muted">
            {content.note.message}
          </Text>
        </Stack>
      </Rail>
    );
  }
  if ('log' in content) {
    const { level, message } = content.log;
    return (
      <Rail glyph={LOG_GLYPHS[level]} last={last}>
        <Text whiteSpace="pre-wrap" color={level === 'info' ? 'fg.muted' : 'fg'}>
          {message}
        </Text>
      </Rail>
    );
  }
  if ('progress' in content) {
    return <ProgressEntry state={content.progress} last={last} running={running} />;
  }
  const { request, state } = content.prompt;
  const message = promptMessage(request);
  if ('pending' in state && inactive) {
    return (
      <Rail glyph={<Glyph color="fg.subtle" icon={<LuDiamond />} />} last={last}>
        <Stack gap="xs">
          <Text color="fg.muted">{message}</Text>
          <Text color="fg.subtle">Waiting for the changed answer</Text>
        </Stack>
      </Rail>
    );
  }
  if ('pending' in state) {
    return (
      <Rail glyph={<Glyph color="fg" icon={<LuDiamond fill="currentColor" />} />} last={last}>
        <CommandPromptForm
          request={request}
          draft={state.pending.draft}
          actions={{
            answer: (answer) => onAnswer(entry.id, answer),
            cancel: onCancel,
            submitLabel: 'Continue',
            cancelLabel: 'Cancel',
          }}
        />
      </Rail>
    );
  }
  if ('answered' in state && 'editing' in change) {
    const { draft, save, stop } = change.editing;
    return (
      <Rail glyph={<Glyph color="fg" icon={<LuDiamond />} />} last={last}>
        <CommandPromptForm
          request={request}
          draft={draft}
          actions={{ answer: save, cancel: stop, submitLabel: 'Save', cancelLabel: 'Keep answer' }}
        />
      </Rail>
    );
  }
  return (
    <Rail
      glyph={
        'answered' in state ? (
          <Glyph color="fg.subtle" icon={<LuDiamond />} />
        ) : (
          <Glyph color="fg.error" icon={<LuX />} />
        )
      }
      last={last}
    >
      {'answered' in state && 'idle' in change ? (
        <Box
          as="button"
          onClick={change.idle.start}
          aria-label={`Change the answer to: ${message}`}
          display="block"
          width="full"
          textAlign="start"
          mx="-xs"
          px="xs"
          borderRadius="sm"
          layerStyle="interactive"
        >
          <Answer message={message} display={state.answered.display} />
        </Box>
      ) : 'answered' in state ? (
        <Answer message={message} display={state.answered.display} />
      ) : (
        <Stack gap="xs">
          <Text color="fg.muted">{message}</Text>
          <Text color="fg.subtle">Cancelled</Text>
        </Stack>
      )}
    </Rail>
  );
}

/** An answered question and its answer. */
function Answer({ message, display }: { message: string; display: string }) {
  return (
    <Stack gap="xs">
      <Text color="fg.muted">{message}</Text>
      <Text>{display}</Text>
    </Stack>
  );
}

const LOG_GLYPHS: Record<CommandLogLevel, ReactNode> = {
  info: <Glyph color="fg.subtle" icon={<LuCircle />} />,
  step: <Glyph color="fg.success" icon={<LuCheck />} />,
  warn: <Glyph color="fg.warning" icon={<LuTriangleAlert />} />,
  error: <Glyph color="fg.error" icon={<LuCircleX />} />,
};

/** Shows active progress with a spinner and, when known, a progress bar. */
function ProgressEntry({
  state,
  last,
  running,
}: {
  state: CommandRunProgressState;
  last: boolean;
  running: boolean;
}) {
  if (state.stopped === null && !running) {
    return (
      <Rail glyph={<Glyph color="fg.subtle" icon={<LuCircleSlash />} />} last={last}>
        <Text color="fg.muted">
          {state.total === null
            ? state.message
            : `${state.message} ${state.current}/${state.total}`}
        </Text>
      </Rail>
    );
  }
  if (state.stopped !== null) {
    return (
      <Rail glyph={<Glyph color="fg.success" icon={<LuCheck />} />} last={last}>
        <Text>{state.stopped}</Text>
      </Rail>
    );
  }
  return (
    <Rail
      glyph={
        <Box display="flex" alignItems="center" justifyContent="center" height="1lh">
          <Spinner size="xs" color="fg.muted" />
        </Box>
      }
      last={last}
    >
      <Stack gap="xs">
        <Text>
          {state.message}
          {state.total === null ? null : (
            <Text as="span" color="fg.muted">
              {` ${state.current}/${state.total}`}
            </Text>
          )}
        </Text>
        {state.total === null ? null : (
          <Progress.Root
            size="xs"
            value={state.current}
            max={state.total}
            aria-label={state.message}
          >
            <Progress.Track>
              <Progress.Range />
            </Progress.Track>
          </Progress.Root>
        )}
      </Stack>
    </Rail>
  );
}

/** Centers an icon on the entry's first line. */
function Glyph({ color, icon }: { color: string; icon: ReactNode }) {
  return (
    <Box display="flex" alignItems="center" justifyContent="center" height="1lh">
      <Icon boxSize="3.5" color={color}>
        {icon}
      </Icon>
    </Box>
  );
}

/**
 * Lays out the entry glyph and content, with a connecting rule when another
 * entry follows.
 */
function Rail({ glyph, last, children }: { glyph: ReactNode; last: boolean; children: ReactNode }) {
  return (
    <Grid templateColumns="auto minmax(0, 1fr)" columnGap="md">
      <Stack gap="xs" alignItems="center">
        {glyph}
        {last ? null : <Box flex="1" width="1px" bg="border" minH="2" />}
      </Stack>
      <Box minW="0" pb={last ? 'none' : 'md'}>
        {children}
      </Box>
    </Grid>
  );
}
