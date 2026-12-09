import { FrameNotFoundError } from '../store/frame_store_errors.ts';
import type { MergedDocument } from './merged_document.ts';

export interface FrameDocumentResolver {
  (name: string): Promise<MergedDocument<'frame_definition'>>;
}

/** Resolves frame IDs from a document map; throws {@link FrameNotFoundError} when an ID is absent. */
export function makeResolver(
  documents: ReadonlyMap<string, MergedDocument<'frame_definition'>>,
): FrameDocumentResolver {
  return async (id) => {
    const document = documents.get(id);
    if (!document) {
      throw new FrameNotFoundError(id);
    }
    return document;
  };
}
