import type { AgentBlock } from './agent_block.ts';
import type { AgentImage } from './agent_image.ts';
import type { AgentIssue } from './agent_issue.ts';
import type { AgentView } from './agent_view.ts';

/** Opening tag for the attached-images section in a prompt. */
export const ATTACHED_IMAGES_OPEN_TAG = '<attached_images>';
const ATTACHED_IMAGES_CLOSE_TAG = '</attached_images>';

/** Opening tag for the attached-blocks section in a prompt. */
export const ATTACHED_BLOCKS_OPEN_TAG = '<attached_blocks>';
const ATTACHED_BLOCKS_CLOSE_TAG = '</attached_blocks>';

/** Opening tag for the attached-issues section in a prompt. */
export const ATTACHED_ISSUES_OPEN_TAG = '<attached_issues>';
const ATTACHED_ISSUES_CLOSE_TAG = '</attached_issues>';

/** Opening tag for the current-view section in a prompt. */
export const CURRENT_VIEW_OPEN_TAG = '<current_view>';
const CURRENT_VIEW_CLOSE_TAG = '</current_view>';

/**
 * Returns a pattern for a trailing JSON section. The closing tag is optional
 * because Claude Code may truncate the first prompt when deriving a title.
 */
function trailingSection(openTag: string, closeTag: string, json: string): RegExp {
  return new RegExp(`\\s*${openTag}\\s*(${json}[\\s\\S]*?)\\s*(?:${closeTag})?\\s*$`);
}

const ATTACHED_IMAGES_SECTION = trailingSection(
  ATTACHED_IMAGES_OPEN_TAG,
  ATTACHED_IMAGES_CLOSE_TAG,
  '\\[',
);
const ATTACHED_BLOCKS_SECTION = trailingSection(
  ATTACHED_BLOCKS_OPEN_TAG,
  ATTACHED_BLOCKS_CLOSE_TAG,
  '\\[',
);
const ATTACHED_ISSUES_SECTION = trailingSection(
  ATTACHED_ISSUES_OPEN_TAG,
  ATTACHED_ISSUES_CLOSE_TAG,
  '\\[',
);
const CURRENT_VIEW_SECTION = trailingSection(CURRENT_VIEW_OPEN_TAG, CURRENT_VIEW_CLOSE_TAG, '\\{');

/** Context sections the panel appends to a prompt. */
export interface PromptContext {
  /** Images attached to the prompt, with their stored file paths. */
  images: readonly AgentImage[];
  /** Blocks the user attached; empty when none. */
  blocks: readonly AgentBlock[];
  /** Validation findings the user attached; empty when none. */
  issues: readonly AgentIssue[];
  /** The open view, or `null` when no view is open. */
  view: AgentView | null;
}

/** A stored prompt split into its text and context sections. */
export interface PromptText extends PromptContext {
  /** The text that the user typed. */
  text: string;
}

function section(openTag: string, closeTag: string, value: unknown): string {
  return `\n\n${openTag}\n${JSON.stringify(value, null, 2)}\n${closeTag}`;
}

/**
 * Appends image, block, and issue sections to `text`, followed by the current
 * view section when one is open.
 */
export function appendPromptContext(
  text: string,
  { images, blocks, issues, view }: PromptContext,
): string {
  return [
    text,
    images.length > 0 ? section(ATTACHED_IMAGES_OPEN_TAG, ATTACHED_IMAGES_CLOSE_TAG, images) : '',
    blocks.length > 0 ? section(ATTACHED_BLOCKS_OPEN_TAG, ATTACHED_BLOCKS_CLOSE_TAG, blocks) : '',
    issues.length > 0 ? section(ATTACHED_ISSUES_OPEN_TAG, ATTACHED_ISSUES_CLOSE_TAG, issues) : '',
    view ? section(CURRENT_VIEW_OPEN_TAG, CURRENT_VIEW_CLOSE_TAG, view) : '',
  ].join('');
}

/** Parses a section's JSON, or returns `null` when the JSON is incomplete or invalid. */
function parseSection<T>(json: string): T | null {
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/**
 * Returns the prompt text and parsed image, block, issue, and view sections. The
 * function removes incomplete sections from the text and returns empty values
 * for those sections.
 */
export function splitPromptContext(stored: string): PromptText {
  let text = stored;
  let view: AgentView | null = null;
  const viewMatch = CURRENT_VIEW_SECTION.exec(text);
  if (viewMatch !== null) {
    view = parseSection<AgentView>(viewMatch[1]!);
    text = text.slice(0, viewMatch.index);
  }
  let issues: readonly AgentIssue[] = [];
  const issuesMatch = ATTACHED_ISSUES_SECTION.exec(text);
  if (issuesMatch !== null) {
    issues = parseSection<AgentIssue[]>(issuesMatch[1]!) ?? [];
    text = text.slice(0, issuesMatch.index);
  }
  let blocks: readonly AgentBlock[] = [];
  const blocksMatch = ATTACHED_BLOCKS_SECTION.exec(text);
  if (blocksMatch !== null) {
    blocks = parseSection<AgentBlock[]>(blocksMatch[1]!) ?? [];
    text = text.slice(0, blocksMatch.index);
  }
  let images: readonly AgentImage[] = [];
  const imagesMatch = ATTACHED_IMAGES_SECTION.exec(text);
  if (imagesMatch !== null) {
    images = parseSection<AgentImage[]>(imagesMatch[1]!) ?? [];
    text = text.slice(0, imagesMatch.index);
  }
  return { text, images, blocks, issues, view };
}
