import { ts } from '@noemata/tinyschema';

/** A file associated with the current view. */
export interface AgentViewFile {
  /** Workspace path of the file (e.g. `@frames/services/index.frame.json`). */
  workspace_path: string;
  /** Absolute path on disk, or `null` when the workspace is not disk-backed. */
  absolute_path: string | null;
}

/** An additional detail about the current view. */
interface AgentViewMetaEntry {
  content: string;
}

/** Snapshot of the app view when a user sends an agent prompt. */
export interface AgentView {
  /** Rendered page title. */
  title: string;
  /** Route path of the open page (e.g. `services/checkout`, `notes.md`). */
  path: string;
  /** The frame of this view, or `null` when no frame is open. */
  frame: {
    /** Route of the frame, e.g. `services/{ServiceName}`. */
    route: string;
    /** Frame ID, e.g. `services/checkout`. */
    frame_id: string;
    /** Path and declared query params of the frame. */
    params?: Record<string, string>;
  } | null;
  /** File associated with this view, or `null` when none. */
  file: AgentViewFile | null;
  /** Open side-panel notebook, or `null` when none is open. */
  open_notebook: AgentViewFile | null;
  /** Context for the current view, or `null` when none is available. */
  context: {
    /** Active time range, or `null` when none is set. */
    timerange: { from: string; to: string } | null;
  } | null;
  /** Additional details about the view. */
  meta: AgentViewMetaEntry[];
}

export const agentViewFileSchema = ts.exact<AgentViewFile>()(
  ts.robject({
    workspace_path: ts.string(),
    absolute_path: ts.oneOf([ts.string(), ts.null()]),
  }),
);

export const agentViewSchema = ts.exact<AgentView>()(
  ts.robject({
    title: ts.string(),
    path: ts.string(),
    frame: ts.oneOf([
      ts.object(
        {
          route: ts.string(),
          frame_id: ts.string(),
          params: ts.object({}, { additionalProperties: ts.string() }),
        },
        { required: ['route', 'frame_id'] },
      ),
      ts.null(),
    ]),
    file: ts.oneOf([agentViewFileSchema, ts.null()]),
    open_notebook: ts.oneOf([agentViewFileSchema, ts.null()]),
    context: ts.oneOf([
      ts.robject({
        timerange: ts.oneOf([ts.robject({ from: ts.string(), to: ts.string() }), ts.null()]),
      }),
      ts.null(),
    ]),
    meta: ts.array(ts.robject({ content: ts.string() })),
  }),
);
