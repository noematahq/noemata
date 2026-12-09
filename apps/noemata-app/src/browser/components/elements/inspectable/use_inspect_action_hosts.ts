import type { RefObject } from 'react';
import { useComponentRenderContext } from '@noemata/frames/browser/renderer/use_component_render_context.ts';
import { captureStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import { SCREENSHOT_BANNER_LOGO } from '../../../../shared/render/screenshot_banner.ts';
import { useColorModeValue } from '../../../ui/color_mode/use_color_mode_value.tsx';
import { captureNodesImage } from './capture_nodes_image.ts';
import type { InspectActionHosts } from './inspect_action.ts';
import type { InspectSelectionEntry } from './inspect_selection.ts';
import { toInspectChatBlock } from './to_inspect_chat_block.ts';
import { useInspectAddToChat } from './use_inspect_add_to_chat.ts';
import { useInspectCopyScreenshot } from './use_inspect_copy_screenshot.ts';
import { useInspectCopySource } from './use_inspect_copy_source.ts';
import { useInspectDeactivate } from './use_inspect_deactivate.ts';
import { useInspectOpenInDebug } from './use_inspect_open_in_debug.ts';
import { useInspectOpenInEditor } from './use_inspect_open_in_editor.ts';

/** Actions and standalone capture function for one block boundary. */
export interface InspectBoundaryActions {
  hosts: InspectActionHosts;
  capture: InspectSelectionEntry['capture'];
}

/**
 * Binds the inspect actions for one block to the destinations provided by the
 * page. Actions without a page handler are omitted. Screenshot and chat actions
 * capture pixels from the block's DOM wrapper.
 */
export function useInspectActionHosts(
  nodeId: string,
  wrapper: RefObject<HTMLElement | null>,
): InspectBoundaryActions {
  const openInEditor = useInspectOpenInEditor();
  const openInDebug = useInspectOpenInDebug();
  const copyScreenshot = useInspectCopyScreenshot();
  const copySource = useInspectCopySource();
  const addToChat = useInspectAddToChat();
  const deactivate = useInspectDeactivate();
  const { engine } = useComponentRenderContext();
  // The two logo files differ in artwork rather than in one color, so the color
  // mode picks between them the way the login page does.
  const logoSrc = useColorModeValue(SCREENSHOT_BANNER_LOGO.light, SCREENSHOT_BANNER_LOGO.dark);

  const capture: InspectSelectionEntry['capture'] = (mode) =>
    captureStandaloneBlock(engine, nodeId, { mode });

  const hosts: InspectActionHosts = {
    ...(openInEditor && {
      onOpenInEditor: () => {
        openInEditor(engine.getNodeSourceLocation(nodeId));
        deactivate?.();
      },
    }),
    ...(openInDebug && {
      onOpenInDebug: () => {
        openInDebug(engine.readableNodeId(nodeId));
        deactivate?.();
      },
    }),
    ...(copyScreenshot && {
      onCopyScreenshot: () => {
        const element = wrapper.current;
        // Mounted whenever this can run — the shield that opened the menu is a
        // child of the wrapper the ref points at; the check satisfies its type.
        if (element) {
          copyScreenshot(captureNodesImage([element], { logoSrc }));
        }
        deactivate?.();
      },
    }),
    ...(copySource && {
      onCopySource: () => {
        copySource([capture('authoring')]);
        deactivate?.();
      },
    }),
    ...(addToChat && {
      onAddToChat: () => {
        const element = wrapper.current;
        if (element) {
          addToChat([toInspectChatBlock(capture, element)]);
        }
        deactivate?.();
      },
    }),
  };
  return { hosts, capture };
}
