import { connectorsDocumentKind } from '../connectors/connectors_document_kind.ts';
import { resourcesDocumentKind } from '../db/resources/resources_document_kind.ts';
import type { DocumentKind, DocumentKindName, DocumentKinds } from '../document/document_kinds.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import {
  overrideDocument,
  type OverrideDocument,
  type OverrideDocumentClass,
} from './override_document.ts';
import {
  mergeFrameDefinition,
  mergePageDefinition,
  mergeResourcesFileDefinition,
  mergeConnectorsFileDefinition,
  mergeTemplatesFileDefinition,
  mergeWorkflowsFileDefinition,
} from './merge_frame_definition.ts';
import { staleOverrideEntries, type StaleOverrideEntry } from './stale_override_entry.ts';
import {
  validateFrameOverride,
  validatePageOverride,
  validateResourcesOverride,
  validateConnectorsOverride,
  validateTemplatesOverride,
  validateWorkflowsOverride,
} from './validate_frame_overrides.ts';

/** What a file kind supplies to apply an overlay to a `MergedDocument` of the kind. */
export interface OverlayKind<K extends DocumentKindName> {
  /** The file kind the overlay applies to. */
  readonly kind: DocumentKind<K>;
  /** The document class of the kind's `.overrides` overlay, which parses in the root context of {@link kind}. */
  readonly override: OverrideDocumentClass<DocumentKinds[K]['override']>;
  /** Throws a `FrameValidationError` under `overlayPath` when `overlay` fails the override schema. */
  validate(overlay: OverrideDocument<DocumentKinds[K]['override']>, overlayPath: string): void;
  /** The merge rules of the kind. The result holds the base's object of each value `override` does not state. */
  merge(
    base: DocumentKinds[K]['definition'],
    override: DocumentKinds[K]['override'],
  ): DocumentKinds[K]['definition'];
}

/** The overlay of the file kind `kind`, with the override schema check and the merge rules of the kind. */
function overlayKind<K extends DocumentKindName>(
  kind: DocumentKind<K>,
  rules: Pick<OverlayKind<K>, 'validate' | 'merge'>,
): OverlayKind<K> {
  return { kind, override: overrideDocument(kind.rootContext), ...rules };
}

/** The overlay of a `*.frame.json` file. */
export const frameOverlay = overlayKind(frameDocumentKind, {
  validate: validateFrameOverride,
  merge: mergeFrameDefinition,
});

/** The overlay of a `*.page.json` file. */
export const pageOverlay = overlayKind(pageDocumentKind, {
  validate: validatePageOverride,
  merge: mergePageDefinition,
});

/** The overlay of a `*.resources.json` file. */
export const resourcesOverlay = overlayKind(resourcesDocumentKind, {
  validate: validateResourcesOverride,
  merge: mergeResourcesFileDefinition,
});

/** The overlay of a `*.connectors.json` file. */
export const connectorsOverlay = overlayKind(connectorsDocumentKind, {
  validate: validateConnectorsOverride,
  merge: mergeConnectorsFileDefinition,
});

/** The overlay of a `*.workflows.json` file. */
export const workflowsOverlay = overlayKind(workflowsDocumentKind, {
  validate: validateWorkflowsOverride,
  merge: mergeWorkflowsFileDefinition,
});

/**
 * The overlay of a `*.templates.json` file. Only the `templates` of the base
 * merge: the merged value holds no other root property of the base file.
 */
export const templatesOverlay = overlayKind(templatesDocumentKind, {
  validate: validateTemplatesOverride,
  merge: (base, override) => mergeTemplatesFileDefinition({ templates: base.templates }, override),
});

const NO_STALE_ENTRIES: readonly StaleOverrideEntry[] = [];

/** The map of named entries that `definition` holds under `key`. */
function entriesOf<E>(definition: object, key: string): Readonly<Record<string, E>> | undefined {
  return (definition as Readonly<Record<string, Readonly<Record<string, E>> | undefined>>)[key];
}

/**
 * The entries of `override` that only set `enabled` for a name `base` does
 * not define. A file kind without named entries has none.
 */
function staleEntries<K extends DocumentKindName>(
  { entriesKey }: DocumentKind<K>,
  base: DocumentKinds[K]['definition'],
  override: DocumentKinds[K]['override'],
  overlayPath: string,
): readonly StaleOverrideEntry[] {
  return entriesKey === null
    ? NO_STALE_ENTRIES
    : staleOverrideEntries(
        entriesKey,
        entriesOf(base, entriesKey),
        entriesOf(override, entriesKey),
        overlayPath,
      );
}

/**
 * Applies the overlay text at `overlayPath` to `base`, with schema validation
 * of the overlay enabled by default. The result is a merged document at the
 * path of `base` that lists the overlay as its last source.
 */
export function applyOverlay<K extends DocumentKindName>(
  kind: OverlayKind<K>,
  base: MergedDocument<K>,
  overlayText: string,
  overlayPath: string,
  options: { schemaValidation: boolean } = { schemaValidation: true },
): MergedDocument<K> {
  const overlay = kind.override.fromText(overlayText, {
    path: overlayPath,
    basePath: base.path,
    cached: base.definitionNode.cached,
  });
  if (options.schemaValidation) {
    kind.validate(overlay, overlayPath);
  }
  return base.withOverlay(
    overlay,
    kind.merge(base.definition, overlay.definition),
    staleEntries(kind.kind, base.definition, overlay.definition, overlayPath),
  );
}
