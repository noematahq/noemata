import { ts } from '@noemata/tinyschema';
import { agentViewFileSchema, type AgentViewFile } from './agent_view.ts';

/**
 * A validation finding or an error raised by a block in the app.
 */
export interface AgentIssue {
  /** The workspace file containing the problem. */
  file: AgentViewFile;
  severity: 'error' | 'warning';
  message: string;
  /** The location in the file as a JSON pointer, or `null` when the problem has none. */
  pointer: string | null;
  /** The 1-based line in the file, or `null` when the problem has no line. */
  line: number | null;
  /**
   * What produced the problem, when the file alone does not say: the rendered
   * state of an online validation finding (`default` or `case N`), or the
   * title of the block that raised an error. `null` for a static finding.
   */
  context: string | null;
}

export const agentIssueSchema = ts.exact<AgentIssue>()(
  ts.robject({
    file: agentViewFileSchema,
    severity: ts.string({ enum: ts.enum('error', 'warning') }),
    message: ts.string(),
    pointer: ts.oneOf([ts.string(), ts.null()]),
    line: ts.oneOf([ts.number(), ts.null()]),
    context: ts.oneOf([ts.string(), ts.null()]),
  }),
);
