import {
  RENDER_CAPTURE_CONTEXT_PROPERTY,
  RENDER_PAGE_OVERRIDE_PROPERTY,
  RENDER_PAGE_OVERRIDE_SETTER_PROPERTY,
  RENDER_RUN_ID_PROPERTY,
  RENDER_STATE_ATTRIBUTE,
} from '@noemata/noemata-app/shared/render/render_state.ts';
import type { RenderPageOverride } from '@noemata/noemata-app/shared/render/render_page_override.ts';
import {
  renderedFile,
  type RenderOverride,
} from '@noemata/frames/shared/runner/render_override.ts';

/**
 * Encodes a `--page` override file for the render route. Base64url preserves
 * quotes and Unicode characters when the CLI sends the file through CDP.
 */
export function encodePageOverride(carried: RenderOverride): string {
  const { path, text } = renderedFile(carried);
  const file: RenderPageOverride =
    'overlay' in carried ? { overlay: { path, text } } : { virtual: { path, text } };
  return Buffer.from(JSON.stringify(file), 'utf8').toString('base64url');
}

/** Builds a script that runs before app code in a newly navigated document. */
export function buildInitialPageOverrideScript({
  encodedPage,
  captureContext,
  runId,
}: {
  encodedPage: string | undefined;
  captureContext: string;
  runId: string;
}): string {
  return (
    `globalThis[${JSON.stringify(RENDER_PAGE_OVERRIDE_PROPERTY)}] = ${JSON.stringify(encodedPage ?? null)};` +
    `globalThis[${JSON.stringify(RENDER_CAPTURE_CONTEXT_PROPERTY)}] = ${JSON.stringify(captureContext)};` +
    `globalThis[${JSON.stringify(RENDER_RUN_ID_PROPERTY)}] = ${JSON.stringify(runId)};`
  );
}

/**
 * Builds an expression that replaces the page override in a loaded render document.
 *
 * The URL, launch mode, and bridge must match. Otherwise the caller navigates
 * and installs the new-document script. The expression updates the run ID
 * before the override so spans from the replacement render use the new run.
 */
export function buildLivePageOverrideExpression({
  url,
  encodedPage,
  captureContext,
  runId,
}: {
  url: string;
  encodedPage: string | undefined;
  captureContext: string;
  runId: string;
}): string {
  return `(() => {
    const setter = globalThis[${JSON.stringify(RENDER_PAGE_OVERRIDE_SETTER_PROPERTY)}];
    if (
      location.href !== ${JSON.stringify(url)} ||
      globalThis[${JSON.stringify(RENDER_CAPTURE_CONTEXT_PROPERTY)}] !== ${JSON.stringify(captureContext)} ||
      typeof setter !== 'function'
    ) {
      return false;
    }
    const encodedPage = ${JSON.stringify(encodedPage ?? null)};
    globalThis[${JSON.stringify(RENDER_RUN_ID_PROPERTY)}] = ${JSON.stringify(runId)};
    document.documentElement.setAttribute(${JSON.stringify(RENDER_STATE_ATTRIBUTE)}, 'pending');
    globalThis[${JSON.stringify(RENDER_PAGE_OVERRIDE_PROPERTY)}] = encodedPage;
    setter(encodedPage);
    return true;
  })()`;
}
