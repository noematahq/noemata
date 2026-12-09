import { createContext, useContext } from 'react';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { DEFAULT_MD_SIZE } from '@noemata/frames-schema/blocks/nodes/blocks/md/md_schema.ts';

/**
 * Base text size for the prose inside a transcript.
 *
 * Prose sets its own size rather than inheriting one (everything inside it is
 * `em`-relative to that base), so a host wanting smaller prose cannot simply
 * style an ancestor. It travels as context rather than a prop because the
 * `Markdown` calls sit several presentational layers below the transcript root,
 * and nothing between them has an opinion about size.
 */
const ProseSizeContext = createContext<Size>(DEFAULT_MD_SIZE);

export const ProseSizeProvider = ProseSizeContext.Provider;

export function useProseSize(): Size {
  return useContext(ProseSizeContext);
}
