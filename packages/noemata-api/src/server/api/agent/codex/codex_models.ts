import type { CodexRPC } from './codex_rpc.ts';

export interface CodexModel {
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
}

/** Reads the complete model catalog reported by this Codex installation. */
export async function listCodexModels(rpc: CodexRPC, signal: AbortSignal): Promise<CodexModel[]> {
  const catalog: CodexModel[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: CodexModel[]; nextCursor: string | null } = await rpc.request(
      'model/list',
      { cursor, limit: 100, includeHidden: false },
      signal,
    );
    catalog.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return catalog;
}
