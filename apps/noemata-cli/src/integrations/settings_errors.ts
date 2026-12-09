import type { CoalescedIssue } from '@noemata/tinyschema';

/** An integration's entry under `integrations.installed` fails its settings schema. */
export class IntegrationSettingsError extends Error {
  readonly integrationId: string;
  readonly issues: CoalescedIssue[];

  constructor(integrationId: string, issues: CoalescedIssue[]) {
    const detail = issues.map((issue) => `${issue.pointer || '/'}: ${issue.message}`).join('; ');
    super(`integrations.installed.${integrationId}: ${detail}`);
    this.name = 'IntegrationSettingsError';
    this.integrationId = integrationId;
    this.issues = issues;
  }

  static is(error: unknown): error is IntegrationSettingsError {
    return error instanceof IntegrationSettingsError;
  }
}
