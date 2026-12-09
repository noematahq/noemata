import { toBasePath } from '@noemata/frames-store/file_kinds.ts';
import { PAGE_EXTENSION } from '@noemata/frames-store/get_frame_paths.ts';
import type {
  RenderPageOverride,
  RenderPageOverrideFile,
} from '../../../shared/render/render_page_override.ts';

/**
 * The decoded page override: absent, a file to add to the render workspace,
 * or a decode failure for the render surface to report.
 */
export type PageOverride =
  | { status: 'absent' }
  | { status: 'present'; file: RenderPageOverride }
  | { status: 'error'; message: string };

const SHAPE_MESSAGE =
  '`page` must be `{ overlay: { path, text } }` or `{ virtual: { path, text } }` for a page file.';

/**
 * Decodes a base64url-encoded JSON {@link RenderPageOverride}.
 *
 * The CLI embeds this string in a CDP script. Base64url encoding avoids quote
 * and Unicode escaping in the script.
 */
export function decodePageOverride(encoded: string | undefined): PageOverride {
  if (encoded === undefined || encoded === '') {
    // Live replacements need a fresh identity, including when they select the
    // authored page, to restart the render.
    return { status: 'absent' };
  }
  let json: string;
  try {
    json = decodeBase64URL(encoded);
  } catch {
    return { status: 'error', message: '`page` is not valid base64url.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    return {
      status: 'error',
      message: `\`page\` is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const file = toRenderPageOverride(parsed);
  return file === null ? { status: 'error', message: SHAPE_MESSAGE } : { status: 'present', file };
}

/** Returns `value` as a page-file override, or `null` when it does not match that shape. */
function toRenderPageOverride(value: unknown): RenderPageOverride | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  const pageSuffix = `.${PAGE_EXTENSION}`;
  if ('overlay' in value) {
    const overlay = toFile(value.overlay);
    const base = overlay === null ? null : toBasePath(overlay.path);
    return overlay !== null && base !== null && base.endsWith(pageSuffix) ? { overlay } : null;
  }
  if ('virtual' in value) {
    const virtual = toFile(value.virtual);
    return virtual !== null && virtual.path.endsWith(pageSuffix) ? { virtual } : null;
  }
  return null;
}

function toFile(value: unknown): RenderPageOverrideFile | null {
  if (
    value === null ||
    typeof value !== 'object' ||
    !('path' in value) ||
    !('text' in value) ||
    typeof value.path !== 'string' ||
    typeof value.text !== 'string'
  ) {
    return null;
  }
  return { path: value.path, text: value.text };
}

function decodeBase64URL(value: string): string {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
