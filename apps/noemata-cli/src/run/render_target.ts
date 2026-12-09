import type { FrameStore, FrameStoreOptions } from '@noemata/frames/shared/store/frame_store.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { CatalogPlanner } from '@noemata/frames/shared/catalog/catalog_planner.ts';
import {
  carriedStoreInputs,
  overrideSectionKeys,
  renderedFile,
  toRenderOverride,
  type RenderOverride,
} from '@noemata/frames/shared/runner/render_override.ts';
import {
  resolveRunTarget,
  type RunTarget,
} from '@noemata/frames/shared/runner/resolve_run_target.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { readPageOverride, type RenderOverrideInputs } from './page_override.ts';
import { toWorkspacePaths } from './resolve_target.ts';

export interface ResolveRenderTargetOptions {
  /** The positional argument: a route, or a path to a frame/page file. */
  target: string;
  projectDir: string;
  cwd: string;
  /** Whether the `.overrides` overlays on disk apply. */
  overrides: boolean;
  /** The flags that replace the page of the target. */
  override: RenderOverrideInputs;
  /** Reads credential statuses reported by `@expr/from_secrets`. */
  credentials: CredentialClient | null;
  /** Plans workflow changes for `@expr/from_workflows` with `plan`, or `null` to report none. */
  planner: CatalogPlanner | null;
  /** The SQL dialect of the project's database driver. */
  dialect: FrameStoreOptions['dialect'];
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
}

/** A resolved target, its frame store, and the files to validate. */
export interface RenderTarget extends RunTarget {
  /** The project's frames with the page override applied, when present. */
  store: FrameStore;
  /** The file that holds the override, or `null` when no override was given. */
  carried: RenderOverride | null;
  /**
   * Workspace paths for static validation: the rendered document and the
   * frame that supplies its view. Frame validation compiles the view; page
   * validation does not.
   */
  gatedPaths: string[];
}

/** Resolves the render target and applies any page override. */
export async function resolveRenderTarget(
  options: ResolveRenderTargetOptions,
): Promise<RenderTarget> {
  const { target, projectDir, cwd, overrides, credentials, planner, dialect, signal } = options;
  const [baseStore, override] = await Promise.all([
    openCheckoutFrameStore(
      { dir: projectDir, signal },
      { dialect, overlays: { overrides }, credentials, planner },
    ),
    readPageOverride(options.override),
  ]);
  const resolved = await resolveRunTarget({
    target,
    store: baseStore,
    workspacePaths: (input) => toWorkspacePaths(input, projectDir, cwd),
    overrideSections: overrideSectionKeys(override),
  });

  // Build the store with the override before resolving the rendered document.
  // Reuse the project store when no override is present.
  const carried =
    override === null ? null : toRenderOverride(resolved.documentPath, override, resolved.routeId);
  const store =
    carried === null
      ? baseStore
      : await openCheckoutRenderStore({
          dir: projectDir,
          overrides,
          credentials,
          planner,
          dialect,
          carried,
          signal,
        });
  const renderedPath =
    carried === null ? resolved.documentPath : renderedFile(carried).renderedPath;
  return {
    ...resolved,
    store,
    carried,
    gatedPaths: [renderedPath, resolved.viewSourcePath].filter((path) => path !== null),
  };
}

/**
 * Opens a frame store over the checkout at `dir` with `carried` applied: a
 * virtual page as a supplied file, an overlay as an injected overlay. `null`
 * opens the checkout as it is.
 */
async function openCheckoutRenderStore(options: {
  dir: string;
  /** Whether the `.overrides` overlays on disk apply. */
  overrides: boolean;
  credentials: CredentialClient | null;
  planner: CatalogPlanner | null;
  /** The SQL dialect of the project's database driver. */
  dialect: FrameStoreOptions['dialect'];
  carried: RenderOverride | null;
  signal: AbortSignal;
}): Promise<FrameStore> {
  const { dir, overrides, credentials, planner, dialect, carried, signal } = options;
  const { files, injected } = carriedStoreInputs(carried);
  return openCheckoutFrameStore(
    { dir, signal, files },
    { dialect, overlays: { overrides, injected }, credentials, planner },
  );
}
