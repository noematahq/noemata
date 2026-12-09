import type {
  TemplateDefinition,
  TemplateKind,
} from '@noemata/frames-schema/templates/templates_definition.ts';
import type { FileFrame } from '../store/file_frame.ts';

/** A template declared in a workspace file. */
export interface TemplateEntry {
  /** `<workspace path>#/<segment>/<name>`, accepted by `use`. */
  ref: string;
  kind: TemplateKind;
  /** The template's key in its section. */
  name: string;
  /** Workspace path of the declaring file. */
  path: string;
  /** The frame and route that host the file, or `null` when the file has no host. */
  fileFrame: FileFrame | null;
  /** Whether the declaring file is in a local directory. */
  local: boolean;
  definition: TemplateDefinition<unknown>;
}

export interface TemplateListing {
  entries: TemplateEntry[];
  /** Errors by the path of the file that failed to load. */
  errors: Map<string, Error[]>;
}
