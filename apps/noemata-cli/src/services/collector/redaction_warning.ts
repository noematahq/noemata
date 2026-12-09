import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { readClaudeCodeSettings } from '../../init/claude_code_hook/claude_code_settings.ts';
import type { SettingsOwner } from '../../integrations/settings.ts';

/**
 * The one case redaction cannot cover, as a warning line, or `null` when it
 * can. With `collector: external` the project sends to a collector it does not
 * generate the config for, so the redacting transform statements are never
 * written and content flows into whatever that collector exports to. The gates
 * closed in `settings.json` still apply at the source, so this is a partial
 * failure and a warning rather than an error.
 */
export function redactionUnenforceableWarning(
  config: Pick<ProjectConfig, 'collect' | 'integrations'>,
  claudeCode: SettingsOwner,
): string | null {
  const collect = config.collect;
  if (
    !readClaudeCodeSettings(config.integrations, claudeCode)?.redact_content ||
    !collect?.collector
  ) {
    return null;
  }
  if (fromExternalVariant(collect.collector).type !== 'external') {
    return null;
  }
  return (
    'claude_code.redact_content is set, but this project uses an external collector. ' +
    'Redaction of transcripts, tool inputs and tool results is enforced by collector ' +
    'config this project does not own, so that content reaches your database unless the ' +
    'collector owning it redacts too. Prompt and assistant text are still suppressed at ' +
    'the source.'
  );
}
