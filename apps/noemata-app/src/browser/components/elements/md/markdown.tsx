import { Box } from '@chakra-ui/react';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { DEFAULT_MD_SIZE } from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';
import { StaticProse } from './pm/static_prose.tsx';
import { PROSE_STYLES } from './prose_styles.ts';

export interface MarkdownProps {
  text: string;
  /**
   * Base text size, picking a {@link PROSE_STYLES} entry. Prose sets its own
   * size rather than inheriting one — everything inside it is `em`-relative to
   * this — so a host that wants smaller prose says so here.
   */
  size?: Size;
}

/**
 * Renders Markdown prose to React via TipTap's static renderer, under the shared
 * {@link PROSE_STYLES}. Used wherever plain prose is shown (e.g. agent session
 * messages); `@element/md` uses the same static path for prose-only documents.
 * Renders `block` and `sql` fences as code blocks. Message headings have no
 * anchor IDs, which avoids duplicate IDs when a message appears on a page.
 */
export function Markdown({ text, size = DEFAULT_MD_SIZE }: MarkdownProps) {
  return (
    <Box css={PROSE_STYLES[size]}>
      <StaticProse text={text} cells={false} anchors={false} />
    </Box>
  );
}
