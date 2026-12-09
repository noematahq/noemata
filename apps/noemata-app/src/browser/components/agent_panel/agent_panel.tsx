import { useLoaderData } from '@tanstack/react-router';
import { useCallback, useState, useSyncExternalStore } from 'react';
import type { AgentProviderContext } from '@noemata/specs/api/internal/auth/context.ts';
import type { AgentCapability } from '@noemata/specs/model/agent/agent_capability.ts';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import { toaster } from '../../ui/toaster_instance.ts';
import { readImageFiles } from '../agent_attachments/read_image_files.ts';
import { attachmentImage } from '../agent_attachments/agent_attachments.ts';
import { useAgentAttachments } from '../agent_attachments/use_agent_attachments.ts';
import { useCurrentViewRegistry } from '../current_view/use_current_view.ts';
import { useFileEditorContext } from '../editor_panel/use_file_editor_context.ts';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import { AgentFileDiff } from './agent_file_diff.tsx';
import { AgentPanelView } from './agent_panel_view.tsx';
import type { FileDiffRenderer } from './agent_session_items.ts';
import { useAgentLoginCheck } from './use_agent_login_check.ts';
import { useAgentModels } from './use_agent_models.ts';
import { useAgentSession } from './use_agent_session.ts';
import { useSessionList } from './use_session_list.ts';
import { useSessionStatuses } from './use_session_statuses.ts';

const NO_CAPABILITIES: readonly AgentCapability[] = [];

/**
 * Renders the agent session and transcript in the side panel. Reads the
 * default model from the server's auth context and the model options from the
 * models route.
 */
export function AgentPanel() {
  const { agent } = useLoaderData({ from: '/index' });
  const providers: AgentProviderContext[] = agent?.providers ?? [];
  const [preferredProvider, saveProvider] = useLocalStorage<AgentProviderId>(
    'noemata:agent:provider',
    () => providers[0]?.provider ?? 'claude_code',
  );
  const [provider, setActiveProvider] = useState(() =>
    providers.some((entry) => entry.provider === preferredProvider)
      ? preferredProvider
      : (providers[0]?.provider ?? preferredProvider),
  );
  const setProvider = useCallback(
    (next: AgentProviderId) => {
      setActiveProvider(next);
      saveProvider(next);
    },
    [saveProvider],
  );
  const providerConfig = providers.find((entry) => entry.provider === provider);
  const models = useAgentModels(provider);

  const currentViewRegistry = useCurrentViewRegistry();
  const { agent: agentPanel, lastFocused } = useSidePanelContext();
  const currentView = useCallback(() => currentViewRegistry.current(), [currentViewRegistry]);

  const session = useAgentSession({
    provider,
    onProviderChange: setProvider,
    initialModel: providerConfig?.default_model,
    initialEffort: providerConfig?.default_effort,
    models,
    currentView,
  });
  const loginCheck = useAgentLoginCheck(provider, session.setLoginRequired);
  const attachmentStore = useAgentAttachments();
  const attachments = useSyncExternalStore(attachmentStore.subscribe, attachmentStore.current);
  const { send } = session;
  const sendWithAttachments = useCallback(
    (text: string) => {
      const attached = attachmentStore.current();
      const sent = send(text, {
        blocks: attached.flatMap((attachment) => ('block' in attachment ? [attachment.block] : [])),
        images: attached.flatMap((attachment) => attachmentImage(attachment) ?? []),
        issues: attached.flatMap((attachment) => ('issue' in attachment ? [attachment.issue] : [])),
      });
      if (sent) {
        attachmentStore.clear();
      }
      return sent;
    },
    [attachmentStore, send],
  );
  const addImageFiles = useCallback(
    (files: readonly File[]) => {
      // The attachment store outlives the panel. Reading can finish after the panel closes.
      void readImageFiles(files).then((images) => {
        const tooLarge = attachmentStore.addImages(images);
        if (tooLarge.length > 0) {
          toaster.create({
            title: 'Images exceed the prompt size limit',
            description: `Not attached: ${tooLarge.join(', ')}`,
            type: 'error',
          });
        }
      });
    },
    [attachmentStore],
  );
  const { openFile } = useFileEditorContext();
  const { sessionId } = session;
  const renderFileDiff: FileDiffRenderer = (turn, file) =>
    sessionId === undefined ? null : (
      <AgentFileDiff
        key={`${sessionId}:${turn}:${file.path}`}
        sessionId={sessionId}
        turn={turn}
        path={file.path}
      />
    );
  const sessionList = useSessionList();
  const sessionStatuses = useSessionStatuses();
  return (
    <AgentPanelView
      turns={session.turns}
      status={session.status}
      sessionId={session.sessionId}
      title={session.title}
      error={session.error}
      login={
        session.loginRequired && {
          login: session.loginRequired,
          checking: loginCheck.checking,
          onCheck: loginCheck.check,
        }
      }
      providers={providers.map((entry) => entry.provider)}
      provider={provider}
      onProviderChange={(next) =>
        session.setProvider(
          next,
          providers.find((entry) => entry.provider === next)?.default_model ?? '',
          providers.find((entry) => entry.provider === next)?.default_effort,
        )
      }
      models={models}
      model={session.model}
      onModelChange={session.setModel}
      effort={session.effort}
      onEffortChange={session.setEffort}
      capabilities={providerConfig?.capabilities ?? NO_CAPABILITIES}
      sessions={sessionList.sessions}
      sessionStatuses={sessionStatuses}
      sessionsLoading={sessionList.loading}
      sessionsError={sessionList.error}
      onOpenSessions={sessionList.load}
      onSelectSession={session.openSession}
      attachments={attachments}
      onRemoveAttachment={attachmentStore.remove}
      onAddImageFiles={addImageFiles}
      queued={session.queued}
      usage={session.usage}
      onSend={sendWithAttachments}
      onStop={session.stop}
      onSendNow={session.sendNow}
      onRemoveQueued={session.removeQueued}
      onReset={session.reset}
      onDelete={session.deleteSession}
      onClose={agentPanel.close}
      active={lastFocused === 'agent'}
      renderFileDiff={renderFileDiff}
      onEditFile={openFile}
    />
  );
}
