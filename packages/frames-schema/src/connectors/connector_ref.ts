/** The suffix of a connectors file; `FILE_KIND.connectors` in `@noemata/frames-store` is the file kind. */
const CONNECTORS_FILE_SUFFIX = '.connectors.json';

/**
 * Returns whether a `then` reference names a connector entry rather than an
 * expression template: its file part is a connectors file. A ref without a
 * file part names a template in the authoring document.
 */
export function isConnectorRef(ref: string): boolean {
  const hashIdx = ref.indexOf('#');
  return hashIdx > 0 && ref.slice(0, hashIdx).endsWith(CONNECTORS_FILE_SUFFIX);
}

/** Parses a connector entry ref, `<path>#<name>`, into its file and entry name. */
export function parseConnectorRef(ref: string): { fileId: string; name: string } | null {
  const hashIdx = ref.indexOf('#');
  if (hashIdx <= 0) {
    return null;
  }
  const fileId = ref.slice(0, hashIdx);
  const name = ref.slice(hashIdx + 1);
  if (!fileId.endsWith(CONNECTORS_FILE_SUFFIX) || name.length === 0 || name.includes('/')) {
    return null;
  }
  return { fileId, name };
}
