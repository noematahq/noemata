import {
  Box,
  Button,
  Collapsible,
  HStack,
  Icon,
  Progress,
  Spinner,
  Stack,
  Text,
  VisuallyHidden,
} from '@chakra-ui/react';
import { useState, type MouseEvent, type ReactNode } from 'react';
import {
  LuChevronRight,
  LuCircleCheck,
  LuCircleDashed,
  LuCircleX,
  LuMessageSquarePlus,
  LuTriangleAlert,
} from 'react-icons/lu';
import { TINT } from '../../ui/tint.ts';
import { Tooltip } from '../../ui/tooltip.tsx';
import { ValidationFindings } from './validation_findings.tsx';
import { openableRowProps } from './openable_row.ts';
import type { PublishIssue, PublishProgress, PublishValidation } from './publish_types.ts';

export interface ValidationStatusProps {
  /** The name of the validation, for example `Schema validation`. */
  title: string;
  validation: PublishValidation;
  /** Starts the validation. */
  onCheck: () => void;
  /** Stops a running validation, or is `null` when the page should hide Cancel. */
  onCancel: (() => void) | null;
  /** Why the validation cannot start, shown on the disabled Run button, or `null` when it can. */
  disabledReason: string | null;
  /** Opens a finding's file in the editor at the finding. */
  onReveal: (issue: PublishIssue) => void;
  /** Adds findings to the agent prompt. */
  onAttach: (issues: readonly PublishIssue[]) => void;
}

/** The finding lists in display order: errors above warnings. */
const SEVERITIES = ['error', 'warning'] as const;

const NO_ISSUES: readonly PublishIssue[] = [];

/** The number of findings listed before Show more. */
const PREVIEW_COUNT = 5;

/**
 * Shows a validation's state and its Run, Run again, or Cancel button. A
 * finished validation lists its first five findings below the row, and the
 * rest after Show more. New findings open the list. Errors block
 * publishing; warnings remain visible for review. Selecting a finding opens
 * its file in the editor, and findings can be added to the agent prompt.
 */
export function ValidationStatus({
  title,
  validation,
  onCheck,
  onCancel,
  disabledReason,
  onReveal,
  onAttach,
}: ValidationStatusProps) {
  const issues = 'checked' in validation ? validation.checked.issues : NO_ISSUES;
  const [open, setOpen] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [shown, setShown] = useState(issues);
  // New findings open the list again and show only the first few.
  if (shown !== issues) {
    setShown(issues);
    setOpen(true);
    setShowAll(false);
  }
  const errors = issues.filter((issue) => issue.severity === 'error');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  const ordered = [...errors, ...warnings];
  const listed = showAll ? ordered : ordered.slice(0, PREVIEW_COUNT);
  const hidden = ordered.length - listed.length;
  const progress = 'checking' in validation ? validation.checking.progress : null;
  const stop = (event: MouseEvent) => event.stopPropagation();

  const run = (label: string) => (
    <Tooltip content={disabledReason} disabled={disabledReason === null} showArrow>
      <Box as="span" display="inline-flex">
        <Button
          size="xs"
          variant="outline"
          aria-label={`${label} ${title.toLowerCase()}`}
          disabled={disabledReason !== null}
          pointerEvents={disabledReason === null ? undefined : 'none'}
          onClick={(event) => {
            stop(event);
            onCheck();
          }}
        >
          {label}
        </Button>
      </Box>
    </Tooltip>
  );
  const action: ReactNode =
    'checking' in validation ? (
      onCancel === null ? null : (
        <Button
          size="xs"
          variant="outline"
          aria-label={`Cancel ${title.toLowerCase()}`}
          onClick={(event) => {
            stop(event);
            onCancel();
          }}
        >
          Cancel
        </Button>
      )
    ) : 'idle' in validation ? (
      run('Run')
    ) : (
      run('Run again')
    );

  const toggles = ordered.length > 0;
  // The attach-all button takes the palette of the worst finding; the row's other buttons stay neutral.
  const palette = errors.length > 0 ? 'red' : 'orange';
  return (
    <Stack gap="none">
      <HStack
        gap="sm"
        minH="10"
        paddingX="sm"
        // A row without findings is not clickable; its hover fill divides the rows.
        {...(toggles
          ? { layerStyle: 'interactive' as const, ...openableRowProps(() => setOpen(!open), false) }
          : { _hover: { bg: 'bg.muted' }, transition: 'backgrounds' })}
        aria-expanded={toggles ? open : undefined}
      >
        <Box key={stateOf(validation)} display="contents" animationStyle="reveal">
          <StatusIcon validation={validation} />
          {toggles ? (
            <Stack gap="none" flex="1" minW="0" paddingY="xs">
              <Text truncate>{title}</Text>
              <Text textStyle="caption" color="fg.muted" truncate>
                {findingsTextOf(errors.length, warnings.length)}
              </Text>
            </Stack>
          ) : (
            <Text flex="1" minW="0" truncate color="fg.muted">
              {title}
              {'idle' in validation ? (
                <VisuallyHidden>: not run</VisuallyHidden>
              ) : (
                `: ${stateTextOf(validation)}`
              )}
            </Text>
          )}
          {progress === null ? null : (
            <Text textStyle="caption" color="fg.muted" truncate minW="0" maxW="40%">
              {progress.target}
            </Text>
          )}
        </Box>
        {toggles ? (
          <>
            <Button
              size="xs"
              variant="plain"
              colorPalette={palette}
              bg={TINT.soft}
              color="fg"
              _hover={{ bg: TINT.medium }}
              _active={{ bg: TINT.strong }}
              flexShrink={0}
              onClick={(event) => {
                stop(event);
                onAttach(ordered);
              }}
            >
              <LuMessageSquarePlus />
              Add all to chat
            </Button>
            <Icon boxSize="3.5" color="fg.subtle" rotate={open ? '90deg' : undefined}>
              <LuChevronRight />
            </Icon>
          </>
        ) : null}
        {/* The slot keeps the button's end edge in place while its label changes. */}
        <HStack minW="24" justifyContent="end" flexShrink={0} onClick={stop}>
          {action}
        </HStack>
      </HStack>
      {progress === null ? null : (
        <Progress.Root
          size="xs"
          value={progress.index}
          max={progress.total}
          colorPalette={progress.failed > 0 ? 'red' : 'blue'}
          striped
          animated
          animationStyle="reveal"
          marginX="sm"
          aria-label={`${title} progress`}
        >
          <Progress.Track>
            <Progress.Range />
          </Progress.Track>
        </Progress.Root>
      )}
      {toggles ? (
        <Collapsible.Root open={open} onOpenChange={(details) => setOpen(details.open)}>
          <Collapsible.Content>
            <Stack gap="xs" marginTop="xs">
              {SEVERITIES.map((severity) => {
                const found = listed.filter((issue) => issue.severity === severity);
                return found.length === 0 ? null : (
                  <ValidationFindings
                    key={severity}
                    tone={severity}
                    issues={found}
                    onReveal={onReveal}
                    onAttach={onAttach}
                  />
                );
              })}
              {hidden === 0 ? null : (
                <Button
                  size="xs"
                  variant="ghost"
                  alignSelf="start"
                  color="fg.muted"
                  onClick={() => setShowAll(true)}
                >
                  Show {hidden} more
                </Button>
              )}
            </Stack>
          </Collapsible.Content>
        </Collapsible.Root>
      ) : null}
    </Stack>
  );
}

function StatusIcon({ validation }: { validation: PublishValidation }) {
  if ('checking' in validation) {
    return <Spinner boxSize="4" color="fg.muted" />;
  }
  if ('idle' in validation) {
    return (
      <Icon boxSize="4" color="fg.subtle">
        <LuCircleDashed />
      </Icon>
    );
  }
  if ('failed' in validation) {
    return (
      <Icon boxSize="4" color="fg.error">
        <LuCircleX />
      </Icon>
    );
  }
  const { issues } = validation.checked;
  if (issues.length === 0) {
    return (
      <Icon boxSize="4" color="fg.success">
        <LuCircleCheck />
      </Icon>
    );
  }
  const errors = issues.some((issue) => issue.severity === 'error');
  return (
    <Icon boxSize="4" color={errors ? 'fg.error' : 'fg.warning'}>
      {errors ? <LuCircleX /> : <LuTriangleAlert />}
    </Icon>
  );
}

/** Names the state, so the row's fade-in restarts when the state changes. */
function stateOf(validation: PublishValidation): string {
  if ('checked' in validation) {
    return validation.checked.issues.length === 0 ? 'clean' : 'findings';
  }
  return Object.keys(validation)[0]!;
}

/** Describes a validation without findings. */
function stateTextOf(validation: PublishValidation): string {
  if ('checking' in validation) {
    return progressOf(validation.checking.progress);
  }
  if ('failed' in validation) {
    return `could not run. ${validation.failed.message}`;
  }
  return 'no problems found';
}

/** Counts the findings, and asks for the errors to be fixed when there are any. */
function findingsTextOf(errors: number, warnings: number): string {
  const parts = [
    errors > 0 ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : null,
    warnings > 0 ? `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : null,
  ].filter((part) => part !== null);
  const blocking = errors > 0 ? ' — fix the errors before you publish' : '';
  return `${parts.join(' and ')}${blocking}`;
}

function progressOf(progress: PublishProgress | null): string {
  if (progress === null) {
    return 'checking…';
  }
  const failed = progress.failed > 0 ? `, ${progress.failed} failed` : '';
  return `rendering ${progress.index} of ${progress.total}${failed}`;
}
