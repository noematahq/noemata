import { Badge, Box, Heading, HStack, Stack } from '@chakra-ui/react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CommandInputError } from '@noemata/commands/command_input_errors.ts';
import { FlyoutPanel, FlyoutShell } from '../../components/elements/drawer/flyout_panel.tsx';
import { useEscapeToClose } from '../../components/elements/drawer/use_escape_to_close.ts';
import { SIZE_TO_WIDTH } from '../../components/elements/util/size.ts';
import type { CommandRunView } from './command_run.ts';
import { CommandRunCloseDialog, type CommandRunCloseWarning } from './command_run_close_dialog.tsx';
import { CommandRunEntryView, type CommandPromptChange } from './command_run_entry.tsx';
import type {
  CommandPromptAnswer,
  CommandRunEntry,
  CommandRunStatus,
} from './command_run_transcript.ts';

export interface CommandRunFlyoutProps {
  /** The command's words, such as `publish` or `secret set`. */
  command: string;
  run: CommandRunView;
  /** Closes the flyout. The owner aborts the run when it is still going. */
  onClose(): void;
}

/**
 * Shows command output in order and the pending prompt as a form. While the
 * command asks its questions, clicking an answered prompt moves the form to it;
 * the entries after it fade until the form saves, which restarts the questions
 * (see `CommandRun`), or keeps the answer. The transcript scrolls to its newest
 * entry. Closing, by the close button or Escape, asks for confirmation while
 * the user has answers to lose or the command is committing.
 */
export function CommandRunFlyout({ command, run, onClose }: CommandRunFlyoutProps) {
  const { entries, status } = useSyncExternalStore(run.subscribe, run.getSnapshot);
  const [editing, setEditing] = useState<number | null>(null);
  const [warning, setWarning] = useState<CommandRunCloseWarning | null>(null);
  const requestClose = () => {
    const next = closeWarning(status, entries);
    if (next === null) {
      onClose();
    } else {
      setWarning(next);
    }
  };
  useEscapeToClose(warning === null, requestClose);

  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [entries.length, status]);

  const onAnswer = useCallback(
    (id: number, answer: CommandPromptAnswer): string | null => {
      return inputErrorOf(() => run.answer(id, answer));
    },
    [run],
  );
  const onCancel = useCallback(() => run.cancel(), [run]);

  const editingIndex = entries.findIndex((entry) => entry.id === editing);
  const running = 'asking' in status || 'committing' in status;

  const changeOf = (id: number): CommandPromptChange => {
    if (!run.canChange(id)) {
      return LOCKED;
    }
    if (editing !== id) {
      return { idle: { start: () => setEditing(id) } };
    }
    return {
      editing: {
        draft: run.answerOf(id),
        save: (answer) => {
          const error = inputErrorOf(() => run.change(id, answer));
          if (error === null) {
            setEditing(null);
          }
          return error;
        },
        stop: () => setEditing(null),
      },
    };
  };

  const width = SIZE_TO_WIDTH.md;
  return (
    <FlyoutShell width={width} boundary={null}>
      <FlyoutPanel
        id="command-run"
        width={width}
        title={
          <HStack gap="sm" minW="0">
            <Heading as="h2" size="md" fontFamily="mono" truncate>
              {command}
            </Heading>
            <StatusBadge status={status} />
          </HStack>
        }
        closeLabel={running ? 'Stop the command' : 'Close'}
        onClose={requestClose}
      >
        <Box flex="1" minH="0" overflowY="auto" px="xl" py="lg">
          <Stack gap="none">
            {entries.map((entry, index) => (
              <CommandRunEntryView
                key={entry.id}
                entry={entry}
                last={index === entries.length - 1 && !('failed' in status)}
                running={running}
                onAnswer={onAnswer}
                onCancel={onCancel}
                change={changeOf(entry.id)}
                inactive={editingIndex !== -1 && index > editingIndex}
              />
            ))}
            {'failed' in status ? (
              <CommandRunEntryView
                entry={{
                  id: -1,
                  content: { log: { level: 'error', message: status.failed.message } },
                }}
                last
                running={false}
                onAnswer={onAnswer}
                onCancel={onCancel}
                change={LOCKED}
                inactive={false}
              />
            ) : null}
          </Stack>
          <div ref={end} />
        </Box>
      </FlyoutPanel>
      <CommandRunCloseDialog
        command={command}
        warning={warning}
        onConfirm={() => {
          setWarning(null);
          onClose();
        }}
        onCancel={() => setWarning(null)}
      />
    </FlyoutShell>
  );
}

const LOCKED: CommandPromptChange = { locked: {} };

/**
 * The warning that closing needs: while asking, once a prompt was asked;
 * while committing, always. A finished run closes without one.
 */
function closeWarning(
  status: CommandRunStatus,
  entries: readonly CommandRunEntry[],
): CommandRunCloseWarning | null {
  if ('committing' in status) {
    return { committing: {} };
  }
  if ('asking' in status && entries.some((entry) => 'prompt' in entry.content)) {
    return { answering: {} };
  }
  return null;
}

/** Returns a thrown `CommandInputError` message, or `null` when the action succeeds. */
function inputErrorOf(action: () => void): string | null {
  try {
    action();
    return null;
  } catch (error) {
    if (CommandInputError.is(error)) {
      return error.message;
    }
    throw error;
  }
}

function StatusBadge({ status }: { status: CommandRunStatus }) {
  if ('asking' in status) {
    return (
      <Badge size="sm" variant="subtle" colorPalette="blue">
        Asking
      </Badge>
    );
  }
  if ('committing' in status) {
    return (
      <Badge size="sm" variant="subtle" colorPalette="orange">
        Applying
      </Badge>
    );
  }
  if ('succeeded' in status) {
    return (
      <Badge size="sm" variant="subtle" colorPalette="green">
        Done
      </Badge>
    );
  }
  if ('failed' in status) {
    return (
      <Badge size="sm" variant="subtle" colorPalette="red">
        Failed
      </Badge>
    );
  }
  return (
    <Badge size="sm" variant="subtle">
      Cancelled
    </Badge>
  );
}
