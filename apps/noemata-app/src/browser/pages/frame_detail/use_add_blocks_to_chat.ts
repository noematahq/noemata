import { useLoaderData } from '@tanstack/react-router';
import { useCallback } from 'react';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type { AgentBlockAttachment } from '../../components/agent_attachments/agent_attachments.ts';
import { readImage } from '../../components/agent_attachments/read_image_files.ts';
import { useAgentAttachments } from '../../components/agent_attachments/use_agent_attachments.ts';
import { buildAgentViewFile } from '../../components/current_view/agent_view_file.ts';
import type { InspectChatBlock } from '../../components/elements/inspectable/inspect_mode_context.tsx';
import { useSidePanelContext } from '../../components/side_panel/use_side_panel_context.ts';
import { toaster } from '../../ui/toaster_instance.ts';

/**
 * The title an attached block shows: the `title` of its authored block, or the
 * block type when it has none.
 */
export function capturedBlockTitle(fragment: unknown): string {
  if (fragment === null || typeof fragment !== 'object') {
    return 'Block';
  }
  const [type, props] = Object.entries(fragment)[0] ?? [];
  const title =
    props !== null && typeof props === 'object' ? (props as { title?: unknown }).title : undefined;
  return typeof title === 'string' && title.trim() ? title : (type ?? 'Block');
}

/** The agent's description of a captured block. */
export function toAgentBlock(
  captured: CapturedStandaloneBlock,
  workspaceAbsolutePath: string | null,
): AgentBlock {
  const { source, frame, fragment } = captured.capture;
  return {
    title: capturedBlockTitle(fragment),
    file: source ? buildAgentViewFile({ workspacePath: source.path, workspaceAbsolutePath }) : null,
    line: source?.line ?? null,
    frame_id: frame?.frameId ?? null,
    block: captured.block,
    warnings: captured.warnings,
  };
}

/**
 * Returns the agent's description of each selected block with its screenshot,
 * once every screenshot capture has settled. Each screenshot is named
 * `<title>.png` after its block, and is `null` when its capture failed.
 */
export async function toBlockAttachments(
  selected: readonly InspectChatBlock[],
  workspaceAbsolutePath: string | null,
): Promise<AgentBlockAttachment[]> {
  return await Promise.all(
    selected.map(async ({ captured, screenshot }) => {
      const block = toAgentBlock(captured, workspaceAbsolutePath);
      return {
        block,
        screenshot: await screenshot.then(
          (blob) => readImage(blob, `${block.title}.png`, 'image/png'),
          () => null,
        ),
      };
    }),
  );
}

/**
 * Opens the agent panel once the screenshot captures have read the selected
 * blocks from the page. Adds each selected block with its screenshot to the
 * composer as one attachment, after every screenshot capture settles.
 * Reports blocks without authored source, failed captures, and screenshots
 * over the prompt image limit in toasts. A block is attached without its
 * screenshot when the capture fails or the screenshot exceeds the limit.
 */
export function useAddBlocksToChat(): (selected: ReadonlyArray<InspectChatBlock | null>) => void {
  const { working_directory: workingDirectory } = useLoaderData({ from: '/index' });
  const workspaceAbsolutePath = workingDirectory?.absolute_path ?? null;
  const attachments = useAgentAttachments();
  const { agent } = useSidePanelContext();

  return useCallback(
    (selected) => {
      const present = selected.filter((block) => block !== null);
      const missing = selected.length - present.length;
      if (missing > 0) {
        toaster.create({
          title:
            missing === 1
              ? 'A block has no authored source and was not added'
              : `${missing} blocks have no authored source and were not added`,
          type: 'error',
        });
      }
      if (present.length === 0) {
        return;
      }
      // Opening the panel narrows the page, so wait until each capture has read its block.
      void Promise.all(present.map((block) => block.domRead)).then(() => agent.open());
      // The attachment store outlives the page. Captures can finish after navigation.
      void toBlockAttachments(present, workspaceAbsolutePath).then((blocks) => {
        const tooLarge = attachments.addBlocks(blocks);
        const failed = blocks.filter((block) => block.screenshot === null).length;
        if (failed > 0) {
          toaster.create({
            title:
              failed === 1
                ? 'Could not capture a screenshot of a block'
                : `Could not capture screenshots of ${failed} blocks`,
            description: 'The block JSON is attached without it.',
            type: 'error',
          });
        }
        if (tooLarge.length > 0) {
          toaster.create({
            title: 'Screenshots exceed the prompt size limit',
            description: `Attached without a screenshot: ${tooLarge.join(', ')}`,
            type: 'error',
          });
        }
      });
    },
    [agent, attachments, workspaceAbsolutePath],
  );
}
