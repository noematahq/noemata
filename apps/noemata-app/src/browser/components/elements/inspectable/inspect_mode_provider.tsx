import { useMemo } from 'react';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import type { NodeSourceLocation } from '@noemata/frames/shared/blocks/runtime/node_source_location.ts';
import { type InspectChatBlock, InspectModeContext } from './inspect_mode_context.tsx';
import { InspectSelectionProvider } from './inspect_selection_provider.tsx';

/**
 * Provides inspect-mode state to the frame render subtree. The frame detail
 * page wraps its renderer in this so every `InspectableComponent` beneath it
 * can react to the top-bar toggle and run the page's actions on the selected
 * blocks. The selection is shared by the boundaries under one provider.
 */
export function InspectModeProvider({
  active,
  onOpenInEditor,
  onOpenInDebug,
  onCopyScreenshot,
  onCopySource,
  onAddToChat,
  onDeactivate,
  children,
}: {
  active: boolean;
  onOpenInEditor?: (location?: NodeSourceLocation) => void;
  onOpenInDebug?: (nodeId: string) => void;
  onCopyScreenshot?: (image: Promise<Blob>) => void;
  onCopySource?: (captured: ReadonlyArray<CapturedStandaloneBlock | null>) => void;
  onAddToChat?: (blocks: ReadonlyArray<InspectChatBlock | null>) => void;
  onDeactivate?: () => void;
  children: React.ReactNode;
}) {
  const value = useMemo(
    () => ({
      active,
      openInEditor: onOpenInEditor,
      openInDebug: onOpenInDebug,
      copyScreenshot: onCopyScreenshot,
      copySource: onCopySource,
      addToChat: onAddToChat,
      deactivate: onDeactivate,
    }),
    [
      active,
      onOpenInEditor,
      onOpenInDebug,
      onCopyScreenshot,
      onCopySource,
      onAddToChat,
      onDeactivate,
    ],
  );
  return (
    <InspectModeContext.Provider value={value}>
      <InspectSelectionProvider>{children}</InspectSelectionProvider>
    </InspectModeContext.Provider>
  );
}
