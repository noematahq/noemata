import { createContext } from 'react';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type { AgentIssue } from '@noemata/specs/api/agent/agent_issue.ts';
import {
  AGENT_IMAGES_MAX_BASE64_LENGTH,
  type AgentImageData,
} from '@noemata/specs/api/agent/agent_image.ts';

/** A block and its screenshot on their way to an agent prompt. */
export interface AgentBlockAttachment {
  block: AgentBlock;
  /**
   * Screenshot of the block as the page showed it, or `null` when the capture
   * failed or the image did not fit the prompt's image limit.
   */
  screenshot: AgentImageData | null;
}

/** A block, image, or validation finding waiting for an agent prompt. */
export type AgentAttachment =
  | ({
      /** Identifies the attachment in the composer. */
      id: string;
    } & AgentBlockAttachment)
  | { id: string; image: AgentImageData }
  | { id: string; issue: AgentIssue };

/** Returns the image an attachment adds to the prompt, or `null` when it adds none. */
export function attachmentImage(attachment: AgentAttachment): AgentImageData | null {
  if ('image' in attachment) {
    return attachment.image;
  }
  return 'block' in attachment ? attachment.screenshot : null;
}

/**
 * Stores blocks, their screenshots, images, and validation findings for the
 * next prompt.
 */
export class AgentAttachments {
  #attachments: readonly AgentAttachment[] = [];
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly current = (): readonly AgentAttachment[] => this.#attachments;

  /**
   * Appends blocks in input order. Drops screenshots that exceed the remaining
   * image limit and returns the titles of those blocks.
   */
  addBlocks(blocks: readonly AgentBlockAttachment[]): string[] {
    let length = this.#imagesLength();
    const tooLarge: string[] = [];
    const added = blocks.map(({ block, screenshot }): AgentAttachment => {
      const fits =
        screenshot !== null && length + screenshot.data.length <= AGENT_IMAGES_MAX_BASE64_LENGTH;
      if (fits) {
        length += screenshot.data.length;
      } else if (screenshot !== null) {
        tooLarge.push(block.title);
      }
      return { id: crypto.randomUUID(), block, screenshot: fits ? screenshot : null };
    });
    this.#set([...this.#attachments, ...added]);
    return tooLarge;
  }

  /**
   * Appends the images that fit the prompt's image limit, in input order, and
   * returns the names of the images that did not fit. The check runs here
   * rather than before the asynchronous file read, so two reads that finish
   * together cannot both pass against the same remaining capacity.
   */
  addImages(images: readonly AgentImageData[]): string[] {
    let length = this.#imagesLength();
    const added: AgentAttachment[] = [];
    const tooLarge: string[] = [];
    for (const image of images) {
      if (length + image.data.length > AGENT_IMAGES_MAX_BASE64_LENGTH) {
        tooLarge.push(image.name);
        continue;
      }
      length += image.data.length;
      added.push({ id: crypto.randomUUID(), image });
    }
    if (added.length > 0) {
      this.#set([...this.#attachments, ...added]);
    }
    return tooLarge;
  }

  /** Appends problems in input order. A problem already attached is not added again. */
  addIssues(issues: readonly AgentIssue[]): void {
    const attached = this.#attachments.flatMap((attachment) =>
      'issue' in attachment ? [issueKey(attachment.issue)] : [],
    );
    const added = issues
      .filter((issue) => !attached.includes(issueKey(issue)))
      .map((issue): AgentAttachment => ({ id: crypto.randomUUID(), issue }));
    if (added.length > 0) {
      this.#set([...this.#attachments, ...added]);
    }
  }

  /** Combined base64 length of the attached images and block screenshots. */
  #imagesLength(): number {
    return this.#attachments.reduce(
      (sum, attachment) => sum + (attachmentImage(attachment)?.data.length ?? 0),
      0,
    );
  }

  readonly remove = (id: string): void => {
    this.#set(this.#attachments.filter((attachment) => attachment.id !== id));
  };

  clear(): void {
    this.#set([]);
  }

  #set(attachments: readonly AgentAttachment[]): void {
    this.#attachments = attachments;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

function issueKey(issue: AgentIssue): string {
  return JSON.stringify([
    issue.file.workspace_path,
    issue.pointer,
    issue.line,
    issue.context,
    issue.message,
  ]);
}

/** The attachments shared by the pages and the agent panel. */
export const AgentAttachmentsContext = createContext<AgentAttachments | null>(null);
