import { Badge, Box, Icon, Input, Popover, Portal, Span } from '@chakra-ui/react';
import { formatDistanceToNow } from 'date-fns/formatDistanceToNow';
import { useMemo, useState } from 'react';
import { LuFolderSearch, LuSearch } from 'react-icons/lu';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentSessionStatus, SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import { splitPromptContext } from '@noemata/specs/api/agent/agent_prompt_context.ts';
import { IconButton } from '../../ui/icon_button.tsx';
import { TypeaheadList } from '../typeahead/typeahead_list.tsx';
import { TypeaheadRow } from '../typeahead/typeahead_row.tsx';
import { TypeaheadEmptyState, TypeaheadErrorBanner } from '../typeahead/typeahead_status.tsx';
import { edgeRule } from '../../ui/rule.ts';
import type { SessionStatuses } from './use_session_statuses.ts';

/** Badge text and color for each non-idle status. */
const STATUS_BADGES: Record<
  Exclude<AgentSessionStatus, 'idle'>,
  { label: string; colorPalette: 'gray' | 'blue' | 'red' }
> = {
  queued: { label: 'Queued', colorPalette: 'gray' },
  running: { label: 'Running', colorPalette: 'blue' },
  interrupted: { label: 'Interrupted', colorPalette: 'red' },
  external: { label: 'Open elsewhere', colorPalette: 'gray' },
};

function StatusBadge({ status }: { status: AgentSessionStatus | undefined }) {
  if (status === undefined || status === 'idle') {
    return null;
  }
  const { label, colorPalette } = STATUS_BADGES[status];
  return (
    <Badge size="xs" colorPalette={colorPalette}>
      {label}
    </Badge>
  );
}

export interface SessionPickerProps {
  sessions: readonly SessionSummary[];
  /** Non-idle statuses keyed by session ID. */
  statuses: SessionStatuses;
  loading: boolean;
  error?: string;
  /** Called when the picker opens to reload sessions. */
  onOpen(): void;
  /** Opens a session by ID. */
  onSelect?(id: string): void;
  /** Initial popover state. */
  defaultOpen?: boolean;
}

/** Shows searchable sessions with their current status. */
export function SessionPicker({
  sessions,
  statuses,
  loading,
  error,
  onOpen,
  onSelect,
  defaultOpen,
}: SessionPickerProps) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? sessions.filter((s) => s.title.toLowerCase().includes(needle)) : sessions;
  }, [sessions, query]);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => {
        setOpen(details.open);
        if (details.open) {
          onOpen();
        }
      }}
      positioning={{ placement: 'bottom-end' }}
    >
      <Popover.Trigger asChild>
        <IconButton
          size="xs"
          boxSize="7"
          minW="7"
          css={{ '& svg': { boxSize: '4' } }}
          aria-label="Open a past session"
        >
          <LuFolderSearch />
        </IconButton>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content width="80" padding="none" overflow="hidden">
            <Box
              display="flex"
              alignItems="center"
              gap="sm"
              paddingX="md"
              color="fg.muted"
              {...edgeRule('bottom', 'border')}
              _focusWithin={edgeRule('bottom', 'colorPalette.focusRing')}
            >
              <Icon size="sm">
                <LuSearch />
              </Icon>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search sessions…"
                border="none"
                paddingX="none"
                _focusVisible={{ outline: 'none' }}
                autoFocus
              />
            </Box>
            <Box maxH="72" overflowY="auto">
              {matches.length === 0 ? (
                <TypeaheadEmptyState isLoading={loading} emptyLabel="No sessions" />
              ) : (
                <TypeaheadList>
                  {matches.map((session) => (
                    <TypeaheadRow
                      key={session.id}
                      compact
                      label={<Span truncate>{splitPromptContext(session.title).text}</Span>}
                      description={`${AGENT_PROVIDERS.find(({ id }) => id === session.provider)?.label} · ${formatDistanceToNow(session.last_modified, { addSuffix: true })}`}
                      endContent={<StatusBadge status={statuses[session.id]} />}
                      onSelect={() => {
                        onSelect?.(session.id);
                        setOpen(false);
                      }}
                    />
                  ))}
                </TypeaheadList>
              )}
            </Box>
            {error ? <TypeaheadErrorBanner error={new Error(error)} /> : null}
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
