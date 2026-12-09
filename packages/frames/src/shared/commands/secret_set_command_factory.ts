import type { CommandContext, CommandFactory } from '@noemata/commands/command.ts';
import type {
  SecretSetOptions,
  SecretSetResult,
} from '@noemata/frames-schema/commands/secret_set_spec.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { FrameWorkspace } from '../store/open_layered_frame_store.ts';
import { workspaceCommand } from './workspace_command.ts';

/** Creates `secret/set` using the workspace opened by `workspace` and the host's credential client. */
export function createSecretSetCommand<H extends { credentials: CredentialClient }>(
  workspace: (context: CommandContext<SecretSetOptions, never, H>) => Promise<FrameWorkspace>,
): CommandFactory<SecretSetOptions, { json: SecretSetResult }, never, H> {
  return workspaceCommand(async () => {
    const { setSecretValue } = await import('./secret_set_command.ts');
    return (store, directory, context) =>
      setSecretValue(store, directory, context.host.credentials, context);
  }, workspace);
}
