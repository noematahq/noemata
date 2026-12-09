import {
  batchedCatalogPlanner,
  previewRequestOf,
  type CatalogPlanner,
} from '@noemata/frames/shared/catalog/catalog_planner.ts';
import type { PublicationAPI } from '../commands/publication_api.ts';

/**
 * Compares the draft's objects through publication previews on the server
 * without validation, one preview for the plans of one filter that a page
 * requests together.
 */
export function httpCatalogPlanner(publication: PublicationAPI): CatalogPlanner {
  return batchedCatalogPlanner((kinds, filter, signal) =>
    publication.preview(previewRequestOf(filter, kinds), signal),
  );
}
