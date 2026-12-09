import type { SessionBlock } from '@noemata/frames/shared/blocks/nodes/blocks/session/session_types.ts';

/** Element output is TS-typed only (like other elements); not runtime-validated. */
interface ElementSessionInput {
  blocks: SessionBlock[];
}

export type ElementSession = {
  '@element/session': ElementSessionInput;
};
