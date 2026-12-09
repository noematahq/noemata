import type { AgentViewFile } from '@noemata/specs/api/agent/agent_view.ts';

/** Returns workspace and absolute paths for an agent view file. */
export function buildAgentViewFile({
  workspacePath,
  workspaceAbsolutePath,
}: {
  workspacePath: string;
  workspaceAbsolutePath: string | null;
}): AgentViewFile {
  return {
    workspace_path: workspacePath,
    absolute_path:
      workspaceAbsolutePath === null
        ? null
        : `${workspaceAbsolutePath.replace(/\/+$/, '')}/${workspacePath}`,
  };
}
