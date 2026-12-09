import { ts, type Schema } from '@noemata/tinyschema';
import { agentViewFileSchema, type AgentViewFile } from './agent_view.ts';

/** A block attached to an agent prompt. */
export interface AgentBlock {
  /** The block's title, or its block type when it has none. */
  title: string;
  /** File that defines the block, or `null` when unknown. */
  file: AgentViewFile | null;
  /** 1-based line of the block in `file`, or `null` when unknown. */
  line: number | null;
  /** Identifies the frame whose view the block queries, or `null` when unknown. */
  frame_id: string | null;
  /**
   * The authored block as standalone JSON. The `@block/context` contains the
   * page's frame, time range, filters, and context values. Computed values
   * remain expressions in the block JSON.
   */
  block: unknown;
  /** State omitted from the standalone JSON. */
  warnings: string[];
}

// `block` is `unknown`, which defeats the strict `ts.exact` check.
export const agentBlockSchema: Schema<AgentBlock> = ts.robject({
  title: ts.string(),
  file: ts.oneOf([agentViewFileSchema, ts.null()]),
  line: ts.oneOf([ts.number(), ts.null()]),
  frame_id: ts.oneOf([ts.string(), ts.null()]),
  block: ts.any(),
  warnings: ts.array(ts.string()),
});
