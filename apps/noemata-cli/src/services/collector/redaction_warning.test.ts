import { beforeAll, describe, expect, it } from 'vitest';
import { loadIntegrations } from '../../integrations/load_integrations.ts';
import type { LoadedIntegration } from '../../integrations/loaded_integration.ts';
import { requireIntegration } from '../../testing/stand_in_integration.ts';
import { redactionUnenforceableWarning } from './redaction_warning.ts';

describe('redactionUnenforceableWarning', () => {
  let claudeCode: LoadedIntegration;

  beforeAll(async () => {
    claudeCode = requireIntegration(await loadIntegrations(), 'claude_code');
  });

  it('warns when the collector belongs to someone else', () => {
    const warning = redactionUnenforceableWarning(
      {
        integrations: { installed: { claude_code: { redact_content: true } } },
        collect: { collector: { external: { hosts: 'http://localhost:4318' } } },
      },
      claudeCode,
    );
    expect(warning).toContain('external collector');
  });

  it('stays quiet for a collector this project owns', () => {
    expect(
      redactionUnenforceableWarning(
        {
          integrations: { installed: { claude_code: { redact_content: true } } },
          collect: { collector: { binary: {} } },
        },
        claudeCode,
      ),
    ).toBeNull();
  });

  it('stays quiet when redaction was never asked for', () => {
    expect(
      redactionUnenforceableWarning(
        {
          integrations: { installed: { claude_code: {} } },
          collect: { collector: { external: { hosts: 'http://localhost:4318' } } },
        },
        claudeCode,
      ),
    ).toBeNull();
    expect(redactionUnenforceableWarning({}, claudeCode)).toBeNull();
  });
});
