import { useCallback } from 'react';
import type { AgentIssue } from '@noemata/specs/api/agent/agent_issue.ts';
import { useAuthBootstrap } from '../../bootstrap/use_auth_bootstrap.ts';
import { useAgentAttachments } from '../../components/agent_attachments/use_agent_attachments.ts';
import { buildAgentViewFile } from '../../components/current_view/agent_view_file.ts';
import { useSidePanelContext } from '../../components/side_panel/use_side_panel_context.ts';
import type { PublishIssue } from './publish_types.ts';

/**
 * Returns a function that adds findings to the next agent prompt and opens the
 * agent panel. A finding that is already attached is not added again.
 */
export function useAttachIssues(): (issues: readonly PublishIssue[]) => void {
  const { working_directory: workingDirectory } = useAuthBootstrap();
  const workspaceAbsolutePath = workingDirectory?.absolute_path ?? null;
  const attachments = useAgentAttachments();
  const { agent } = useSidePanelContext();
  return useCallback(
    (issues) => {
      attachments.addIssues(
        issues.map((issue): AgentIssue => ({
          file: buildAgentViewFile({ workspacePath: issue.path, workspaceAbsolutePath }),
          severity: issue.severity,
          message: issue.message,
          pointer: issue.pointer,
          line: null,
          context: issue.state,
        })),
      );
      agent.open();
    },
    [agent, attachments, workspaceAbsolutePath],
  );
}
