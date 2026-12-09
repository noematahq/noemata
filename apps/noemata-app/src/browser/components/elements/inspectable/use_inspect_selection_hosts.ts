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

/**
 * Returns the actions available for the selected blocks. A single block uses
 * its own actions. A multi-block selection offers a combined screenshot, the
 * blocks' source, and an action to add the blocks to chat. Running an action
 * exits inspect mode.
 */
export function useInspectSelectionHosts(
  entries: readonly InspectSelectionEntry[],
): InspectActionHosts {
  const copyScreenshot = useInspectCopyScreenshot();
  const copySource = useInspectCopySource();
  const addToChat = useInspectAddToChat();
  const deactivate = useInspectDeactivate();
  const logoSrc = useColorModeValue(SCREENSHOT_BANNER_LOGO.light, SCREENSHOT_BANNER_LOGO.dark);

  const [only] = entries;
  if (only === undefined) {
    return {};
  }
  if (entries.length === 1) {
    return only.hosts;
  }
  return {
    ...(copyScreenshot && {
      onCopyScreenshot: () => {
        copyScreenshot(
          captureNodesImage(
            entries.map((entry) => entry.element),
            { logoSrc },
          ),
        );
        deactivate?.();
      },
    }),
    ...(copySource && {
      onCopySource: () => {
        copySource(entries.map((entry) => entry.capture('authoring')));
        deactivate?.();
      },
    }),
    ...(addToChat && {
      onAddToChat: () => {
        addToChat(entries.map((entry) => toInspectChatBlock(entry.capture, entry.element)));
        deactivate?.();
      },
    }),
  };
}
