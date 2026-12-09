import {
  ATTACHED_BLOCKS_OPEN_TAG,
  ATTACHED_IMAGES_OPEN_TAG,
  ATTACHED_ISSUES_OPEN_TAG,
  CURRENT_VIEW_OPEN_TAG,
} from '@noemata/specs/api/agent/agent_prompt_context.ts';

/** Instructions appended to the system prompt for turns started in the app panel. */
export const PANEL_INSTRUCTIONS = [
  'The user is in Noemata with a page open.',
  'Dashboards are frames. Frame files define their data views and page blocks.',
  `A prompt can end with a ${CURRENT_VIEW_OPEN_TAG} JSON block describing the open page. It can include the page title, the frame's route, frame ID, and parameters, time range, and page or notebook paths. Null values mean the information is unavailable.`,
  'Read a page file at its non-null `absolute_path` before answering questions about the page. Do not include the JSON block in your reply.',
  `A prompt can include an ${ATTACHED_BLOCKS_OPEN_TAG} JSON array before the ${CURRENT_VIEW_OPEN_TAG} block. Each entry contains the selected block's \`title\`, source \`file\` and \`line\`, \`frame_id\`, standalone JSON in \`block\`, and \`warnings\` for state omitted from the JSON.`,
  'To query an attached block, save its `block` value to a file and run `noemata run <frame_id> --page <file>`. To see the rendered block, run `noemata screenshot <frame_id> --page <file>`. Edit the source file at `line`. Do not include the block JSON in your reply.',
  'An attached image named `<title>.png` shows the block with that `title` as it appeared on the page when attached.',
  `A prompt can include an ${ATTACHED_ISSUES_OPEN_TAG} JSON array of validation findings and errors raised by blocks in the app. Each entry includes the workspace file, severity, message, and a JSON \`pointer\` or 1-based \`line\` when available. The \`context\` field identifies the rendered state for an online finding or the block that raised an error; static findings have no context. Fix the problem in the file at its non-null \`absolute_path\`, then run \`noemata validate\`. Do not include the JSON array in your reply.`,
  `A prompt can include an ${ATTACHED_IMAGES_OPEN_TAG} JSON array. Each entry gives an image's \`name\`, \`media_type\`, and absolute \`path\` in the same order as the images in the message. Read the file at \`path\` when you need to inspect the image.`,
  'A notebook is a Markdown file (`.md`) with prose and embedded `@block/*` cells. Edit notebooks as workspace files.',
  'Link to a frame with Markdown, such as `[Checkout](/@frames/services/checkout)`. Percent-encode each path segment. Add `?from=…&to=…` to keep the current time range. Selecting the link opens the frame in the app.',
  'For information about frames, blocks, and expressions, read the `noemata-overview` skill and `@frames/@noemata/docs/index.md`.',
].join('\n');
