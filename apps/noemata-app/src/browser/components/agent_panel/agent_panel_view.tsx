import { Box, Center, HStack, Icon, Menu, Portal, Stack, Text, Textarea } from '@chakra-ui/react';
import {
  Suspense,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  LuBot,
  LuCirclePlus,
  LuCornerDownLeft,
  LuEllipsisVertical,
  LuSquare,
  LuTrash2,
} from 'react-icons/lu';
import type { AgentCapability } from '@noemata/specs/model/agent/agent_capability.ts';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import { IconButton } from '../../ui/icon_button.tsx';
import type { AgentAttachment } from '../agent_attachments/agent_attachments.ts';
import { imageFilesOf } from '../agent_attachments/read_image_files.ts';
import { PanelHeader } from '../side_panel/panel_header.tsx';
import { SessionTimeline } from '../elements/session/session_component.tsx';
import { toLinearVisibleTurns } from '../elements/session/build_session.ts';
import { SessionImage } from '../elements/session/session_image.tsx';
import { AgentCommandRow } from './agent_command_row.tsx';
import { AgentFileChangesRow } from './agent_file_changes_row.tsx';
import type {
  AgentSessionItem,
  AgentSessionTurn,
  FileDiffRenderer,
} from './agent_session_items.ts';
import { AttachmentRows } from './attachment_rows.tsx';
import { commandMenu, type AgentCommand } from './agent_commands.ts';
import type { AgentEffortLevel, AgentModelOption } from './agent_models.ts';
import { AgentIcon } from './agent_icon.tsx';
import { AgentLoginBanner, type AgentLoginBannerProps } from './agent_login_banner.tsx';
import { CommandMenu } from './command_menu.tsx';
import { composerControlItems } from './composer_control_items.tsx';
import { ComposerToolbar, type ToolbarItem } from './composer_toolbar.tsx';
import { ContextUsage } from './context_usage.tsx';
import { DeleteSessionDialog } from './delete_session_dialog.tsx';
import { CAPABILITY_CONTROLS } from './drivers/agent_browser_drivers.ts';
import { QueuedPrompts } from './queued_prompts.tsx';
import { SessionPicker } from './session_picker.tsx';
import type { AgentContextUsage, AgentStatus, QueuedPrompt } from './use_agent_session.ts';
import type { SessionStatuses } from './use_session_statuses.ts';

/** Commands fold into the tool-call group of the Bash call that ran them. */
const STEP_KINDS: ReadonlySet<AgentSessionItem['kind']> = new Set(['command']);

export interface AgentPanelViewProps {
  providers: readonly AgentProviderId[];
  provider: AgentProviderId;
  onProviderChange(provider: AgentProviderId): void;
  turns: AgentSessionTurn[];
  status: AgentStatus;
  /** Active session id; a change means a different session was loaded. */
  sessionId?: string;
  /** Session title; falls back to "Untitled" when absent. */
  title?: string;
  error?: string;
  /** Shown in place of `error` when the agent needs a new login. */
  login?: Omit<AgentLoginBannerProps, 'provider'>;
  /** Models offered in the selector. */
  models: readonly AgentModelOption[];
  /** Selected model value (`''` = default). */
  model: string;
  onModelChange(value: string): void;
  /** Selected effort level. */
  effort: AgentEffortLevel;
  onEffortChange(value: AgentEffortLevel): void;
  /** The capabilities the server reported for the selected provider. */
  capabilities: readonly AgentCapability[];
  /** Past sessions for the picker. */
  sessions: readonly SessionSummary[];
  /** The status of each session that is not idle. */
  sessionStatuses: SessionStatuses;
  sessionsLoading: boolean;
  /** Error from loading the session list, if any. */
  sessionsError?: string;
  /** Called when the picker opens, to (re)load the list. */
  onOpenSessions(): void;
  /** Open a session from the picker by id. */
  onSelectSession(id: string): void;
  /** The prompts that wait for the running turn to end, oldest first. */
  queued: readonly QueuedPrompt[];
  /** The context size after the latest model call; undefined before the provider reports it. */
  usage: AgentContextUsage | undefined;
  /** Blocks waiting for the next prompt. */
  attachments: readonly AgentAttachment[];
  /** Removes an attachment from the composer. */
  onRemoveAttachment(id: string): void;
  /** Attach image files that the user pasted or dropped. */
  onAddImageFiles(files: readonly File[]): void;
  /** Send the draft; returns whether a turn was dispatched (false = nothing to send). */
  onSend(text: string): boolean;
  /** Abort the in-flight turn. */
  onStop(): void;
  /** Stops the running turn so that the queued prompts start as the next turn. */
  onSendNow(): void;
  /** Requests removal of a queued prompt. */
  onRemoveQueued(messageId: string): void;
  onReset(): void;
  /** Delete the active session after confirmation. */
  onDelete(): void;
  /** Close the agent panel. */
  onClose(): void;
  /** Whether this is the last-focused panel — drives the header icon's gradient. */
  active?: boolean;
  /** Renders a file's difference for a turn. */
  renderFileDiff: FileDiffRenderer;
  /** Opens a changed file in the editor. */
  onEditFile(path: string): void;
}

/** Space in pixels between the end of the transcript and the floating composer. */
const COMPOSER_GAP_PX = 16;

/** Height of the transcript fade behind the floating composer. */
const TRANSCRIPT_FADE = '8rem';

/** Distance in pixels from the bottom that counts as pinned. */
const PIN_THRESHOLD = 32;

/** Renders the agent transcript and composer. */
export function AgentPanelView({
  providers,
  provider,
  onProviderChange,
  turns,
  status,
  sessionId,
  title,
  error,
  login,
  models,
  model,
  onModelChange,
  effort,
  onEffortChange,
  capabilities,
  sessions,
  sessionStatuses,
  sessionsLoading,
  sessionsError,
  onOpenSessions,
  onSelectSession,
  queued,
  usage,
  attachments,
  onRemoveAttachment,
  onAddImageFiles,
  onSend,
  onStop,
  onSendNow,
  onRemoveQueued,
  onReset,
  onDelete,
  onClose,
  active = false,
  renderFileDiff,
  onEditFile,
}: AgentPanelViewProps) {
  const renderItem = (item: AgentSessionItem) => {
    switch (item.kind) {
      case 'command':
        return <AgentCommandRow item={item} />;
      case 'prompt_image':
        return <SessionImage src={item.image.src} name={item.image.name} />;
      case 'file_changes':
        return (
          <AgentFileChangesRow
            item={item}
            renderFileDiff={renderFileDiff}
            onEditFile={onEditFile}
          />
        );
    }
  };
  const [draft, setDraft] = useState('');
  // Track the highlighted command and whether Escape dismissed the menu.
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandsDismissed, setCommandsDismissed] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const streaming = status === 'streaming';
  // Another process holds the session; prompting it here would fork its transcript.
  const heldElsewhere = sessionId !== undefined && sessionStatuses[sessionId] === 'external';
  const canSend = Boolean(draft.trim()) && !heldElsewhere;
  const CapabilityControls = CAPABILITY_CONTROLS[provider];

  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // The floating composer covers the end of the transcript. The transcript
  // reserves the composer's height, which grows with the draft and the queue.
  const composerBoxRef = useRef<HTMLDivElement>(null);
  // Keep the transcript at the bottom until the user scrolls up.
  const pinnedRef = useRef(true);

  // Focus the composer when the panel opens.
  useEffect(() => {
    composerRef.current?.focus();
  }, []);

  // Focus the composer after clicks outside interactive elements unless text is selected.
  const focusComposerOnEmptyClick = (event: ReactMouseEvent) => {
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="menuitem"], [tabindex]',
      )
    ) {
      return;
    }
    if (!window.getSelection()?.isCollapsed) {
      return;
    }
    composerRef.current?.focus();
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  };

  const onTranscriptScroll = () => {
    const el = scrollRef.current;
    if (el) {
      pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= PIN_THRESHOLD;
    }
  };

  // Written to the element directly: a padding change needs no render of the transcript.
  useLayoutEffect(() => {
    const composer = composerBoxRef.current;
    const transcript = scrollRef.current;
    if (composer === null || transcript === null || typeof ResizeObserver === 'undefined') {
      return;
    }
    const reserve = () => {
      transcript.style.paddingBottom = `${composer.offsetHeight + COMPOSER_GAP_PX}px`;
      // A taller composer moves the end of the transcript.
      if (pinnedRef.current) {
        transcript.scrollTop = transcript.scrollHeight;
      }
    };
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(composer);
    return () => observer.disconnect();
  }, []);

  // Follow new content while the transcript is pinned to the bottom.
  useLayoutEffect(() => {
    if (pinnedRef.current) {
      scrollToBottom();
    }
  }, [turns]);

  // Show the latest message when the selected session changes.
  useLayoutEffect(() => {
    pinnedRef.current = true;
    scrollToBottom();
  }, [sessionId]);

  const commands = commandsDismissed ? undefined : commandMenu(draft);
  const activeIndex = commands ? Math.min(commandIndex, commands.length - 1) : 0;

  const changeDraft = (value: string) => {
    setDraft(value);
    setCommandsDismissed(false);
    setCommandIndex(0);
  };

  // Replace the draft with the command token (trailing space hides the menu),
  // leaving the user to type the message after it.
  const selectCommand = (command: AgentCommand) => {
    setDraft(`/${command.name} `);
    setCommandIndex(0);
  };

  // Show Stop only when a turn runs and the composer is empty.
  const stopping = streaming && !canSend;

  const submit = () => {
    // The server queues this prompt behind the running turn.
    if (!canSend) {
      return;
    }
    // Clear the composer only when the session accepts the draft.
    if (onSend(draft)) {
      setDraft('');
    }
  };

  // Intercept paste and drop only when the transfer contains supported images.
  const attachImages = (event: SyntheticEvent, transfer: DataTransfer | null) => {
    const files = imageFilesOf(transfer);
    if (files.length > 0) {
      event.preventDefault();
      onAddImageFiles(files);
    }
  };

  const onComposerKeyDown = (event: KeyboardEvent) => {
    if (commands) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setCommandIndex((index) => (index + 1) % commands.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setCommandIndex((index) => (index - 1 + commands.length) % commands.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setCommandsDismissed(true);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        selectCommand(commands[activeIndex]);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const capabilityProps = {
    capabilities,
    sessionId,
    sessionStored: turns.length > 0,
    sessionStatus: sessionId === undefined ? undefined : sessionStatuses[sessionId],
    streaming,
  };
  const toolbarItems: ToolbarItem[] = [
    ...composerControlItems({
      providers,
      provider,
      providerLocked: sessionId !== undefined,
      onProviderChange,
      models,
      model,
      onModelChange,
      effort,
      onEffortChange,
    }),
    ...(CapabilityControls
      ? [
          {
            key: 'capabilities',
            // The Desktop control renders only for a stored session that offers it.
            label:
              capabilities.includes('open_in_desktop') && sessionId !== undefined ? 'desktop' : '',
            inline: (
              <Suspense fallback={null}>
                <CapabilityControls {...capabilityProps} placement="toolbar" />
              </Suspense>
            ),
            menu: (
              <Suspense fallback={null}>
                <CapabilityControls {...capabilityProps} placement="menu" />
              </Suspense>
            ),
          },
        ]
      : []),
  ];

  const titleEl = (
    <HStack gap="sm" minW="0">
      <Box flexShrink={0} display="inline-flex">
        <AgentIcon size="sm" active={active} />
      </Box>
      {title ? (
        <Text fontSize="sm" fontWeight="semibold" truncate>
          {title}
        </Text>
      ) : (
        <Text fontSize="sm" color="fg.muted" truncate>
          (Untitled conversation)
        </Text>
      )}
    </HStack>
  );

  return (
    <Stack height="100%" gap="none" onClick={focusComposerOnEmptyClick}>
      <DeleteSessionDialog
        open={confirmingDelete}
        title={title ?? 'This conversation'}
        onCancel={() => setConfirmingDelete(false)}
        onDelete={() => {
          setConfirmingDelete(false);
          onDelete();
        }}
      />
      <PanelHeader
        title={titleEl}
        onClose={onClose}
        actions={
          <>
            <IconButton
              size="xs"
              aria-label="New conversation"
              onClick={onReset}
              disabled={turns.length === 0}
            >
              <LuCirclePlus />
            </IconButton>
            <SessionPicker
              sessions={sessions}
              statuses={sessionStatuses}
              loading={sessionsLoading}
              error={sessionsError}
              onOpen={onOpenSessions}
              onSelect={onSelectSession}
            />
            <Menu.Root positioning={{ placement: 'bottom-end' }}>
              <Menu.Trigger asChild>
                <IconButton size="xs" aria-label="More actions">
                  <LuEllipsisVertical />
                </IconButton>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content>
                    <Menu.Item
                      value="delete"
                      disabled={sessionId === undefined}
                      onSelect={() => setConfirmingDelete(true)}
                    >
                      <LuTrash2 />
                      Delete
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          </>
        }
      />

      <Box position="relative" flexGrow={1} minH={0}>
        <Box
          ref={scrollRef}
          onScroll={onTranscriptScroll}
          position="absolute"
          inset="0"
          overflowY="auto"
          padding="xl"
          // Dissolve the transcript as it passes behind the composer; the 0.25
          // alpha floor keeps faded text faintly legible rather than vanishing.
          css={{
            maskImage: `linear-gradient(to bottom, rgba(0,0,0,1) calc(100% - ${TRANSCRIPT_FADE}), rgba(0,0,0,0.25) 100%)`,
            WebkitMaskImage: `linear-gradient(to bottom, rgba(0,0,0,1) calc(100% - ${TRANSCRIPT_FADE}), rgba(0,0,0,0.25) 100%)`,
          }}
        >
          {turns.length === 0 && !streaming ? (
            <Center height="100%">
              <Stack align="center" gap="md">
                <Center
                  boxSize="16"
                  borderRadius="full"
                  colorPalette="brand"
                  bg="colorPalette.solid"
                  color="colorPalette.contrast"
                >
                  <Icon as={LuBot} boxSize="8" />
                </Center>
                <Text color="fg.muted">How can I help you today?</Text>
              </Stack>
            </Center>
          ) : (
            <SessionTimeline
              turns={toLinearVisibleTurns(turns)}
              showFoot={false}
              loading={streaming}
              // A step below the default: the panel is a narrow side column.
              proseSize="sm"
              renderItem={renderItem}
              stepKinds={STEP_KINDS}
            />
          )}
          {login ? (
            <AgentLoginBanner provider={provider} {...login} />
          ) : error ? (
            <Text color="fg.error" marginTop="md">
              {error}
            </Text>
          ) : null}
        </Box>

        <Box
          ref={composerBoxRef}
          position="absolute"
          bottom="0"
          insetX="0"
          mx="sm"
          px="sm"
          pb="md"
          bg="bg"
        >
          <Box position="relative">
            {commands ? (
              <CommandMenu
                commands={commands}
                activeIndex={activeIndex}
                onSelect={selectCommand}
                onHighlight={setCommandIndex}
              />
            ) : null}
            <QueuedPrompts
              prompts={queued}
              canSendNow={streaming}
              onSendNow={onSendNow}
              onRemove={onRemoveQueued}
            />
            <AttachmentRows attachments={attachments} onRemove={onRemoveAttachment} />
            <Box
              bg="bg.panel"
              // Form controls own their borders; the composer grows with its content.
              // eslint-disable-next-line no-restricted-syntax
              borderWidth="1px"
              borderColor="border.emphasized"
              _focusWithin={{ borderColor: 'colorPalette.focusRing' }}
            >
              <Textarea
                ref={composerRef}
                value={draft}
                onChange={(event) => changeDraft(event.target.value)}
                onKeyDown={onComposerKeyDown}
                onPaste={(event) => attachImages(event, event.clipboardData)}
                onDrop={(event) => attachImages(event, event.dataTransfer)}
                placeholder={
                  heldElsewhere
                    ? 'This conversation is open in Claude Desktop or a terminal. Continue it there, or close it there to continue here.'
                    : 'Message agent…  (/ for commands, Shift+Enter for newline)'
                }
                disabled={heldElsewhere}
                rows={2}
                // The draft scrolls past twelve lines so the transcript keeps its space.
                maxH="12lh"
                resize="none"
                autoresize
                bg="transparent"
                borderRadius="none"
                // The surrounding box draws the border and the focus colour.
                borderWidth="0"
                focusVisibleRing="none"
              />
              <ComposerToolbar
                items={toolbarItems}
                trailing={
                  <>
                    {usage ? <ContextUsage usage={usage} /> : null}
                    <IconButton
                      // The `primary` and `secondary` fills of `@block/button`, at the
                      // height of the other toolbar controls.
                      variant={canSend || streaming ? 'primary' : 'secondary'}
                      size="xs"
                      aria-label={stopping ? 'Stop' : 'Send message'}
                      onClick={stopping ? onStop : submit}
                      disabled={!streaming && !canSend}
                    >
                      {stopping ? <LuSquare /> : <LuCornerDownLeft />}
                    </IconButton>
                  </>
                }
              />
            </Box>
          </Box>
        </Box>
      </Box>
    </Stack>
  );
}
