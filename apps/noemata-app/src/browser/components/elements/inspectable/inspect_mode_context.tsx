import { createContext } from 'react';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import type { NodeSourceLocation } from '@noemata/frames/shared/blocks/runtime/node_source_location.ts';

/** A selected block on its way to the agent chat. */
export interface InspectChatBlock {
  /** The block's `agent`-mode standalone capture. */
  captured: CapturedStandaloneBlock;
  /** The block's pending PNG capture, without the Noemata banner. */
  screenshot: Promise<Blob>;
  /**
   * Resolves after snapDOM has read the block from the page, including when
   * snapshot creation fails. Earlier layout changes can alter the screenshot.
   */
  domRead: Promise<void>;
}

interface InspectModeValue {
  /** When true, inspectable components highlight on hover and become clickable. */
  active: boolean;
  /**
   * Open the inspected block's source file in the editor — at `location.path`
   * and `location.line` when known (the block may live in an embedded frame or
   * a `*.templates.json`, not the displayed frame), otherwise the current frame
   * at the top. Supplied by the page hosting the renderer; absent in contexts
   * with no editor (Storybook, headless).
   */
  openInEditor?: (location?: NodeSourceLocation) => void;
  /**
   * Open the inspected block in the debug panel — reveal the panel and navigate
   * to this block's inspectable detail (`nodeId` is its readable id). Supplied by
   * the page hosting the renderer; absent where there is no debug panel.
   */
  openInDebug?: (nodeId: string) => void;
  /**
   * Receive the selected blocks captured as one PNG — the page decides where the
   * image goes (the clipboard today). The capture arrives *pending* rather than
   * resolved, so the destination can issue its write within the click that
   * asked for it (see `copyScreenshotToClipboard`); a rejection is the capture
   * failing, and the destination reports it. Absent where no image destination
   * exists (Storybook, headless).
   */
  copyScreenshot?: (image: Promise<Blob>) => void;
  /**
   * Receives one `authoring`-mode standalone capture for each selected block.
   * A block without authored source produces `null`. Absent when the page has
   * no destination for a block's source.
   */
  copySource?: (captured: ReadonlyArray<CapturedStandaloneBlock | null>) => void;
  /**
   * Receives one entry for each selected block. A block without authored
   * source produces `null`. Absent when the page has no agent chat.
   */
  addToChat?: (blocks: ReadonlyArray<InspectChatBlock | null>) => void;
  /**
   * Turn inspect mode off — invoked once an inspect action runs, so picking an
   * action exits inspect mode. Supplied by the page hosting the renderer.
   */
  deactivate?: () => void;
}

/** Defaults to inactive so an inspectable renders transparently with no provider. */
export const InspectModeContext = createContext<InspectModeValue>({ active: false });
