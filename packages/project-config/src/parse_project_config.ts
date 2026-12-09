import type { ProjectConfig } from './project_config.ts';
import { InvalidProjectConfigError } from './project_config_errors.ts';
import { validateProjectConfig } from './validate_project_config.ts';

/** Parses and validates a project document, labeling errors with its file path or source name. */
export function parseProjectConfig(content: string, source: string): ProjectConfig {
  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch (cause) {
    throw new InvalidProjectConfigError(source, 'Invalid JSON.', { cause });
  }
  const result = validateProjectConfig(document);
  if ('issues' in result) {
    throw new InvalidProjectConfigError(
      source,
      result.issues.map(({ path, message }) => `${path || '/'}: ${message}`).join('\n'),
    );
  }
  return result.config;
}
